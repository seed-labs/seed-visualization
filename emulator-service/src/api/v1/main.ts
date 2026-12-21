import express from 'express';
import { SocketHandler } from '../../utils/socket-handler';
import { SeedContainerInfo, Emulator, SeedNetInfo } from '../../utils/seedemu-meta';
import { Sniffer } from '../../utils/sniffer';
import { SubmitEvent } from '../../utils/submit-event';
import { PluginManager } from '../../utils/plugin-manager';
import WebSocket from 'ws';
import { Controller } from '../../utils/controller';
import { createRuntimeClient } from '../../runtime';
import { RuntimeNetwork, RuntimeNode } from '../../runtime/types';
import { execFileSync } from 'child_process'

let snifferSubscribers: WebSocket[] = [];
let currentSnifferFilter: string = '';
let visSubscribers: WebSocket[] = [];
let hostSubscribers: WebSocket[] = [];
let packetSubscribers: WebSocket[] = [];
const wsDataType = {
    SNIFF_PACKET: "SNIFF_PACKET",
    CAPTURE_PACKET: "CAPTURE_PACKET"
}
const router = express.Router();
const runtime = createRuntimeClient();
const socketHandler = new SocketHandler(runtime);
const sniffer = new Sniffer(runtime);
const controller = new Controller(runtime);
const submitEvent = new SubmitEvent(runtime);
const pluginManager = new PluginManager();

function toContainerInfo(node: RuntimeNode): SeedContainerInfo {
    const raw = node.raw || {};
    return {
        ...raw,
        Id: raw.Id || node.id,
        Names: raw.Names || [`/${node.name}`],
        Labels: raw.Labels || node.labels,
        State: raw.State || node.status,
        runtime: node.runtime
    } as SeedContainerInfo;
}

function toNetworkInfo(network: RuntimeNetwork): SeedNetInfo {
    const raw = network.raw || {};
    return {
        ...raw,
        Id: raw.Id || network.id,
        Name: raw.Name || network.name,
        Labels: raw.Labels || network.labels
    } as SeedNetInfo;
}

function getDefaultRouteIP(): string {
    const output = execFileSync(
        'ip',
        ['-4', 'route', 'get', '1.1.1.1'],
        { encoding: 'utf8' }
    )

    const match = output.match(/\bsrc\s+(\d{1,3}(?:\.\d{1,3}){3})\b/)

    if (!match) {
        throw new Error(`Cannot determine route source IP: ${output}`)
    }

    return match[1]
}

const getContainers: () => Promise<SeedContainerInfo[]> = async function () {
    var containers = await runtime.listNodes();

    var _containers: SeedContainerInfo[] = containers.map(c => {
        var withMeta = toContainerInfo(c);

        withMeta.meta = {
            hasSession: socketHandler.getSessionManager().hasSession(c.id),
            emulatorInfo: runtime.parseNodeMeta(c)
        };

        return withMeta;
    });

    // filter out undefine (not our nodes)
    return _containers.filter(c => c.meta.emulatorInfo.name);
}

async function getContainerCandidates(id: string): Promise<SeedContainerInfo[]> {
    const containers = await getContainers();

    // Kubernetes IDs include namespace and pod name, so require the full ID.
    // Docker keeps its existing container-ID prefix matching behavior.
    return ['kubernetes', 'k8s'].includes(runtime.kind)
        ? containers.filter(container => container.Id === id)
        : containers.filter(container => container.Id.startsWith(id));
}
socketHandler.getLoggers().forEach(logger => logger.setSettings({
    minLevel: 'warn'
}));
sniffer.getLoggers().forEach(logger => logger.setSettings({
    minLevel: 'warn'
}));
controller.getLoggers().forEach(logger => logger.setSettings({
    minLevel: 'warn'
}));
router.get('/env.js', (req, res, next) => {
    const envVarsForFrontend = {
        CONSOLE: process.env.CONSOLE,
    };
    res.setHeader('Content-Type', 'application/javascript');
    res.send(`window.__ENV__ = ${JSON.stringify(envVarsForFrontend)}`);
});
router.get('/runtime', (req, res) => {
    res.json({
        ok: true,
        result: { kind: runtime.kind }
    });
});
router.get('/network', async function (req, res, next) {
    var networks = await runtime.listNetworks();

    var _networks: SeedNetInfo[] = networks.map(n => {
        var withMeta = toNetworkInfo(n);

        withMeta.meta = {
            emulatorInfo: Emulator.ParseNetMeta(withMeta.Labels)
        };

        return withMeta;
    });

    _networks = _networks.filter(n => n.meta.emulatorInfo.name);

    res.json({
        ok: true,
        result: _networks
    });
});
router.get('/container', async function (req, res, next) {
    const id = req.query.id;
    if (id !== undefined) {
        if (typeof id !== 'string' || id.length === 0) {
            res.json({ok: false, result: 'A single non-empty id query parameter is required.'});
            return;
        }

        const candidates = await getContainerCandidates(id);
        if (candidates.length !== 1) {
            res.json({ok: false, result: `no match or multiple match for container ID ${id}.`});
            return;
        }

        res.json({ok: true, result: candidates[0]});
        return;
    }

    const containers = await getContainers();

    res.json({
        ok: true,
        result: containers
    });
});
router.get('/install', async function (req, res, next) {
    res.json({
        ok: true,
        result: pluginManager.plugins
    });
});
router.post('/install', express.json(), async function (req, res, next) {
    const plugin = req.body.name
    const address = `${getDefaultRouteIP()}:${req.socket.localPort}`
    let ret = await submitEvent.submitEvent(address, (await getContainers()).map(c => c.Id), 'install', plugin);
    if (ret) {
        ret = {
            ok: true,
            result: "install success"
        }
    } else {
        ret = {
            ok: true,
            result: "install error"
        }
    }
    res.json(ret);
});
router.post('/uninstall', express.json(), async function (req, res, next) {
    const plugin = req.body.name
    let ret = await submitEvent.submitEvent('', (await getContainers()).map(c => c.Id), 'uninstall', plugin);
    if (ret) {
        ret = {
            ok: true,
            result: "uninstall success"
        }
    } else {
        ret = {
            ok: true,
            result: "uninstall error"
        }
    }
    res.json(ret);
});
router.get('/container/net', async function (req, res, next) {
    const id = req.query.id;
    if (typeof id !== 'string' || id.length === 0) {
        res.json({ok: false, result: 'A single non-empty id query parameter is required.'});
        return;
    }
    const candidates = await getContainerCandidates(id);

    if (candidates.length != 1) {
        res.json({
            ok: false,
            result: `no match or multiple match for container ID ${id}.`
        });
        return;
    }

    let node = candidates[0];

    res.json({
        ok: true,
        result: await controller.isNetworkConnected(node.Id)
    });
});
router.post('/container/net', express.json(), async function (req, res, next) {
    const id = req.query.id;
    if (typeof id !== 'string' || id.length === 0) {
        res.json({ok: false, result: 'A single non-empty id query parameter is required.'});
        return;
    }
    const candidates = await getContainerCandidates(id);

    if (candidates.length != 1) {
        res.json({
            ok: false,
            result: `no match or multiple match for container ID ${id}.`
        });
        return;
    }

    let node = candidates[0];

    controller.setNetworkConnected(node.Id, req.body.status);

    res.json({
        ok: true
    });
});
router.post('/container/vis/set', express.json(), async function (req, res, next) {
    let id = req.query.id as string;
    let action = req.query.action;

    var candidates = (await getContainers())
        .filter(c => c.Id.startsWith(id));

    if (candidates.length != 1) {
        res.json({
            ok: false,
            result: `no match or multiple match for container ID ${id}.`
        });
        return;
    }
    let option = {
        id: candidates[0].Id,
        static: { borderWidth: 1, size: 25 },
        dynamic: { borderWidth: 4, size: 25 },
        action
    }
    switch (action) {
        case 'flash':
        case 'flashOnce':
            option = { ...option, ...(req.body?.flash ?? {}) };
            break
        case 'highlight':
            const highlight = req.body?.highlight;
            option.static = !highlight || Object.keys(highlight).length === 0
                ? { borderWidth: 4 }
                : highlight;
            break
        default:
            option.static = { borderWidth: 1, size: 25 };
            option.dynamic = { borderWidth: 4, size: 25 };
            break
    }

    var deadSockets: WebSocket[] = [];

    visSubscribers.forEach(socket => {
        if (socket.readyState == 1) {
            socket.send(JSON.stringify({
                source: candidates[0].Id, data: JSON.stringify(option)
            }));
        }

        if (socket.readyState > 1) {
            deadSockets.push(socket);
        }
    });

    deadSockets.forEach(socket => visSubscribers.splice(visSubscribers.indexOf(socket), 1));

    res.json({
        ok: true,
        result: {
            currentFilter: 'success'
        }
    });
});
router.post('/sniff', express.json(), async function (req, res, next) {
    currentSnifferFilter = req.body.filter ?? '';
    sniffer.setListener((nodeId, data) => {
        let deadSockets: WebSocket[] = [];

        snifferSubscribers.forEach(socket => {
            if (currentSnifferFilter !== '') {
                if (socket.readyState == 1) {
                    socket.send(JSON.stringify({
                        type: wsDataType.SNIFF_PACKET, source: nodeId, data: data.toString('utf8')
                    }));
                }
            }

            if (socket.readyState > 1) {
                deadSockets.push(socket);
            }
        });

        deadSockets.forEach(socket => snifferSubscribers.splice(snifferSubscribers.indexOf(socket), 1));
    });

    await sniffer.sniff((await getContainers()).map(c => c.Id), currentSnifferFilter);

    res.json({
        ok: true,
        result: {
            currentFilter: currentSnifferFilter
        }
    });
});
router.get('/sniff', function (req, res, next) {
    res.json({
        ok: true,
        result: {
            currentFilter: currentSnifferFilter
        }
    });
});
router.post('/host', express.json(), async function (req, res, next) {
    let deadSockets: WebSocket[] = [];

    hostSubscribers.forEach(socket => {
        if (socket.readyState == 1) {
            socket.send(JSON.stringify(req.body));
        }

        if (socket.readyState > 1) {
            deadSockets.push(socket);
        }
    });

    deadSockets.forEach(socket => hostSubscribers.splice(hostSubscribers.indexOf(socket), 1));

    res.json({
        ok: true,
        result: ""
    });
})
router.get('/container/bgp', async function (req, res, next) {
    const id = req.query.id;
    if (typeof id !== 'string' || id.length === 0) {
        res.json({ok: false, result: 'A single non-empty id query parameter is required.'});
        return;
    }
    const candidates = await getContainerCandidates(id);

    if (candidates.length != 1) {
        res.json({
            ok: false,
            result: `no match or multiple match for container ID ${id}.`
        });
        return;
    }

    let node = candidates[0];

    res.json({
        ok: true,
        result: await controller.listBgpPeers(node.Id)
    });
});
router.post('/container/bgp', express.json(), async function (req, res, next) {
    const id = req.query.id;
    const peer = req.query.peer;
    if (typeof id !== 'string' || id.length === 0 || typeof peer !== 'string' || peer.length === 0) {
        res.json({ok: false, result: 'Non-empty id and peer query parameters are required.'});
        return;
    }
    const candidates = await getContainerCandidates(id);

    if (candidates.length != 1) {
        res.json({
            ok: false,
            result: `no match or multiple match for container ID ${id}.`
        });
        return;
    }

    let node = candidates[0];

    await controller.setBgpPeerState(node.Id, peer, req.body.status);

    res.json({
        ok: true
    });
});
router.post('/packet', express.json(), async function (req, res, next) {
    let packetNum = 0
    const action = req.body.action ?? ""
    const id = req.body.nodeId ?? (await getContainers()).find(c => c.Names.includes(req.body.nodeName))?.Id
    if (!id) {
        res.json({
            ok: false,
            result: `nodeId: ${id} or nodeName: ${req.body.nodeName} does not exist`
        });
        return;
    }
    sniffer.setCapturePacketListener((nodeId) => {
        if (nodeId != id) {
            return
        }
        let deadSockets: WebSocket[] = [];
        packetNum = action === "restore" ? -1 : packetNum + 1
        packetSubscribers.forEach(socket => {
            if (socket.readyState == 1) {
                socket.send(JSON.stringify({
                    type: wsDataType.CAPTURE_PACKET, source: nodeId, data: {
                        packetNum,
                    }
                }));
            }

            if (socket.readyState > 1) {
                deadSockets.push(socket);
            }
        });

        deadSockets.forEach(socket => snifferSubscribers.splice(snifferSubscribers.indexOf(socket), 1));
    });

    const currentPacketFilter = req.body.filter ?? '';
    await sniffer.sniff([id], currentPacketFilter);

    res.json({
        ok: true,
        result: {
            currentPacketFilter: currentPacketFilter
        }
    });
});

export function registerWebSocketRoutes() {
    router.ws('/console', async function (ws, req) {
        try {
            if (process.env.CONSOLE === 'false') {
                throw Error('CONSOLE is not enabled');
            }
            const id = req.query.id;
            if (typeof id !== 'string' || !id) {
                throw Error('Missing console node ID query parameter.');
            }
            await socketHandler.handleSession(ws, id);
        } catch (e) {
            if (ws.readyState == 1) {
                ws.send(`error creating session: ${e}\r\n`);
                ws.close();
            }
        }
    });
    router.ws('/sniff', async function (ws) {
        snifferSubscribers.push(ws);
    });
    router.ws('/container/vis/set', async function (ws) {
        visSubscribers.push(ws);
    });
    router.ws('/host', async function (ws) {
        hostSubscribers.push(ws);
    });
    router.ws('/packet', async function (ws) {
        packetSubscribers.push(ws);
    });
}

export default router;

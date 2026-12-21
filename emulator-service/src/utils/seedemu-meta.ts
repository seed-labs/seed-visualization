import 'dockerode';
import Dockerode from 'dockerode';

const META_PREFIX = 'org.seedsecuritylabs.seedemu.meta.';

export interface VertexMeta {
    displayname?: string;
    description?: string;
}

export interface SeedEmulatorNode extends VertexMeta {
    name?: string;
    role?: string;
    asn?: number;
    custom?: string;
    longitude?: string;
    latitude?: string;
    nets: {
        name?: string;
        address?: string;
    }[];
    skyseed?: {
        sceneKind?: string,
        orbitId?: string,
    }
}

export interface SeedEmulatorNet extends VertexMeta {
    name?: string;
    scope?: string;
    type?: string;
    prefix?: string;
    longitude?: string;
    latitude?: string;
}

export interface SeedEmulatorMetadata {
    hasSession: boolean;
    emulatorInfo: SeedEmulatorNode;
}

export interface SeedContainerInfo extends Dockerode.ContainerInfo {
    meta: SeedEmulatorMetadata;
}

export interface SeedNetInfo extends Dockerode.NetworkInspectInfo {
    meta: {
        emulatorInfo: SeedEmulatorNet;
    }
}

/**
 * Class with helpers to parse metadata labels.
 */
export class Emulator {

    /**
     * parse node metadata.
     * 
     * @param labels labels, where key is label, and value is value.
     * @returns parsed node metadata object.
     */
    static ParseNodeMeta(labels: {
        [key: string]: string
    }): SeedEmulatorNode {
        var node: SeedEmulatorNode = {
            nets: []
        };

        Object.keys(labels).forEach(label => {
            if (!label.startsWith(META_PREFIX)) return;
            const key = label.replace(META_PREFIX, '');
            const value = labels[label];

            if (key === 'asn') node.asn = Number.parseInt(value);
            if (key === 'nodename') node.name = value;
            if (key === 'role') node.role = value;
            if (key.startsWith('net.')) {
                var [_, i, item] = key.match(/net\.(\d+)\.(\S+)/);
                var ifindex = Number.parseInt(i);
                if (!node.nets[ifindex]) node.nets[ifindex] = {};
                if (item != 'name' && item != 'address') return;
                node.nets[ifindex][item] = value;
            }
            if (key === 'displayname') node.displayname = value;
            if (key === 'description') node.description = value;
            if (key === 'custom') node.custom = value;
            if (key === 'geo.lon') node.longitude = value;
            if (key === 'geo.lat') node.latitude = value;
            if (key === 'skyseed.scene_kind') (node.skyseed ??= {}).sceneKind = value;
            if (key === 'skyseed.orbit_id') (node.skyseed ??= {}).orbitId = value;
        });

        return node;
    }

    /**
     * Parse SEED metadata from a Kubernetes Pod.
     *
     * The full metadata is stored in Pod annotations using the same keys as
     * Docker labels. Kubernetes labels only contain a smaller set of fields,
     * so they are used as fallbacks when the corresponding annotation is not
     * present.
     */
    static ParseKubernetesNodeMeta(pod: any): SeedEmulatorNode {
        const annotations = pod?.metadata?.annotations || {};
        const podLabels = pod?.metadata?.labels || {};
        const labels: { [key: string]: string } = {};

        const labelMappings: { [key: string]: string } = {
            'seedemu.io/asn': `${META_PREFIX}asn`,
            'seedemu.io/name': `${META_PREFIX}nodename`,
            'seedemu.io/role': `${META_PREFIX}role`
        };

        Object.entries(podLabels).forEach(([key, value]) => {
            const metadataKey = labelMappings[key];
            if (metadataKey && typeof value === 'string') {
                labels[metadataKey] = value;
            }
        });

        Object.entries(annotations).forEach(([key, value]) => {
            if (key.startsWith(META_PREFIX) && typeof value === 'string') {
                labels[key] = value;
            }
        });

        return this.ParseNodeMeta(labels);
    }

    /**
     * parse network metadata.
     * 
     * @param labels labels, where key is label, and value is value.
     * @returns parsed network metadata.
     */
    static ParseNetMeta(labels: {
        [key: string]: string
    }): SeedEmulatorNet {
        const net: SeedEmulatorNet = {};

        Object.keys(labels).forEach(label => {
            if (!label.startsWith(META_PREFIX)) return;
            const key = label.replace(META_PREFIX, '');
            const value = labels[label];

            if (key === 'type') net.type = value;
            if (key === 'scope') net.scope = value;
            if (key === 'name') net.name = value;
            if (key === 'prefix') net.prefix = value;
            if (key === 'displayname') net.displayname = value;
            if (key === 'description') net.description = value;
            if (key === 'geo.lon') net.longitude = value;
            if (key === 'geo.lat') net.latitude = value;
        });

        return net;
    }

};

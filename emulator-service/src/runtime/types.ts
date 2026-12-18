import { Duplex, Readable } from 'stream';
import { SeedEmulatorNode } from '../utils/seedemu-meta';

export type RuntimeKind = 'docker' | 'kubernetes' | 'k8s';

export interface RuntimeLabels {
    [key: string]: string | undefined;
}

export interface RuntimeNode {
    id: string;
    name: string;
    runtime: RuntimeKind;
    labels: RuntimeLabels;
    status?: string;
    raw?: any;
}

export interface RuntimeNetwork {
    id: string;
    name: string;
    labels: RuntimeLabels;
    raw?: any;
}

/** Runtime-independent parts of a node ID. */
export interface RuntimeNodeIdentity {
    namespace?: string;
    name: string;
}

export interface RuntimeSession {
    nodeId: string;
    identity?: string;
    stream: Duplex;
    resize?: (size: { h: number, w: number }) => Promise<void>;
}

export interface RuntimeExecResult {
    exitCode: number;
    stdout: string;
    stderr: string;
}

export interface RuntimeExecOptions {
    tty?: boolean;
    stdin?: boolean;
}

export interface RuntimeClient {
    kind: RuntimeKind;

    formatNodeId(identity: RuntimeNodeIdentity): string;
    parseNodeId(nodeId: string): RuntimeNodeIdentity;
    listNodes(): Promise<RuntimeNode[]>;
    parseNodeMeta(node: RuntimeNode): SeedEmulatorNode;
    listNetworks(): Promise<RuntimeNetwork[]>;
    resolveNodeId(idOrPrefix: string): Promise<string>;
    getSessionIdentity(nodeId: string): Promise<string>;
    exec(nodeId: string, cmd: string[], options?: RuntimeExecOptions): Promise<RuntimeExecResult>;
    openSession(nodeId: string, cmd: string[], options?: RuntimeExecOptions): Promise<RuntimeSession>;
    copyToNode(source: Readable, nodeId: string, targetPath: string): Promise<void>;
}

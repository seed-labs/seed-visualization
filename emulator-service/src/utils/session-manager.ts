import { Duplex } from 'stream';
import { Logger } from 'tslog';
import { LogProducer } from '../interfaces/log-producer';
import { RuntimeClient } from '../runtime/types';

export interface Session {
    stream: Duplex,
    identity?: string,
    resize?: (size: { h: number, w: number }) => Promise<void>
};

export type SessionEvent = 'new_session';

/**
 * session manager class.
 * 
 * The session manager providers a way to open an interactive shell session
 * with the container. It keeps track of previously opened sessions and re-open
 * existing sessions if possible.
 */
export class SessionManager implements LogProducer {
    private _logger: Logger;

    private _sessions: {
        [id: string]: Session
    };

    private _runtime: RuntimeClient;

    private _newSessionCallback: (nodeId: string, session: Session) => void;

    /**
     * construct new session manager.
     * 
     * @param runtime container runtime client.
     * @param namespace name prefix for log outputs. this is only used for
     * distinctions between multiple uses of the session manager.
     */
    constructor(runtime: RuntimeClient, namespace: String = '') {
        this._sessions = {};
        this._runtime = runtime;
        this._logger = new Logger({ name: `${namespace}SessionManager` });
    }

    /**
     * get the full length id of a container from a partial id.
     * 
     * @param id partial id
     * @returns full id
     */
    private async _getContainerRealId(id: string): Promise<string> {
        try {
            return await this._runtime.resolveNodeId(id);
        } catch (e) {
            this._logger.error(e);
            throw e;
        }
    }

    /**
     * test if a reuseable session exist for a container.
     * 
     * @param fullId full length id of the container
     * @returns true if exists, false otherwise.
     */
    hasSession(fullId: string): boolean {
        return this._sessions[fullId] && this._sessions[fullId].stream.writable;
        // const stream = this._sessions[fullId]?.stream;
        // return !!stream && !stream.destroyed && stream.writable && !stream.readableEnded;
    }

    getExistingSession(fullId: string): Session | undefined {
        const session = this._sessions[fullId];
        return session && !session.stream.destroyed && session.stream.writable && !session.stream.readableEnded
            ? session
            : undefined;
    }

    /**
     * listen for events.
     * 
     * event: new_session: will be invoked when a new session is created for a
     * node. 
     * 
     * @param event event to listen
     * @param callback callback
     */
    on(event: SessionEvent, callback: (nodeId: string, session: Session) => void) {
        if (event == 'new_session') {
            this._newSessionCallback = callback;
        }
    }

    /**
     * get session for a container.
     * 
     * @param id container id. can be partial
     * @param command (optional) command to start session with. default to
     * ['bash']
     * @returns session
     */
    async getSession(id: string, command: string[] = ['bash'], idIsResolved: boolean = false): Promise<Session> {
        this._logger.info(`getting container ${id}...`);

        var fullId = idIsResolved ? id : await this._getContainerRealId(id);
        this._logger.trace(`${id}'s full id: ${fullId}.`)

        const existingSession = this._sessions[fullId];
        if (existingSession) {
            this._logger.debug(`found existing session for ${id}, checking whether it is reusable...`);
            const stream = existingSession.stream;
            const streamIsOpen = !stream.destroyed && stream.writable && !stream.readableEnded;
            if (streamIsOpen) {
                try {
                    const currentIdentity = await this._runtime.getSessionIdentity(fullId);
                    if (existingSession.identity === currentIdentity) {
                        this._logger.info(`attached to existing session for ${id}.`);
                        return existingSession;
                    }
                } catch (error) {
                    this._logger.warn(`existing session target ${id} is no longer available; opening a new session.`, error);
                }
            }

            delete this._sessions[fullId];
            stream.destroy();
            this._logger.info(`existing session for ${id} is invalid, creating new session.`);
        }

        this._logger.trace(`getting container ${id}...`);

        var runtimeSession = await this._runtime.openSession(fullId, command, {
            tty: true,
            stdin: true
        });
        var stream = runtimeSession.stream;

        this._logger.info(`started session for container ${id}.`);

        this._sessions[fullId] = {
            stream,
            identity: runtimeSession.identity,
            resize: runtimeSession.resize
        };

        const clearSession = () => {
            if (this._sessions[fullId]?.stream === stream) {
                delete this._sessions[fullId];
            }
        };
        stream.once('close', clearSession);
        stream.once('end', clearSession);
        stream.once('error', clearSession);

        if (this._newSessionCallback) {
            this._newSessionCallback(fullId, this._sessions[fullId]);
        }

        return this._sessions[fullId];
    }

    getLoggers(): Logger[] {
        return [this._logger];
    }
};

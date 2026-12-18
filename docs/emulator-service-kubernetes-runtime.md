# emulator-service Kubernetes Runtime Adapter

This document describes the Kubernetes behavior implemented in `emulator-service`. It is the current implementation reference for the emulator-service portion of [the Docker/Kubernetes compatibility design](seed-visualization_Docker_K8s.md); planning notes in that document may describe earlier states.

## Purpose and boundary

`emulator-service` stays deployed as a Docker Compose service. `RUNTIME_BACKEND` selects which emulator runtime it controls:

- `docker` (default) connects to Docker Engine through Dockerode.
- `kubernetes` or `k8s` connects to the Kubernetes API using `@kubernetes/client-node` and kubeconfig credentials.

The public API remains runtime-neutral where possible. Kubernetes Pods are projected into the existing container-shaped API response so current frontends can consume node metadata and runtime controls without calling the Kubernetes API directly.

## Configuration and authentication

| Variable | Meaning | Default / behavior |
|---|---|---|
| `RUNTIME_BACKEND` | Runtime adapter | `docker`; accepts `kubernetes` and `k8s` for Kubernetes |
| `KUBECONFIG` | kubeconfig path visible inside `emulator-service` | If absent, the Kubernetes client loads its default configuration |
| `K8S_NAMESPACE` | Namespace queried for Pods and Network Attachment Definitions | `default` |
| `K8S_LABEL_SELECTOR` | Kubernetes label selector restricting Pod listing | Falls back to `SEED_LABEL_SELECTOR`, then no selector |

The kubeconfig identity is used for API authentication. When kubeconfig has certificate or key paths, those paths must also be available inside the service container. The service does not use Docker Socket access in Kubernetes mode.

The current factory treats values other than `kubernetes` and `k8s` as Docker mode. Set `RUNTIME_BACKEND` explicitly to avoid unintentionally selecting Docker because of a spelling/configuration error.

## Runtime abstraction and identifiers

`RuntimeClient` is the shared contract used by API and service logic. It covers node and network listing, runtime-specific metadata parsing, ID resolution, command execution, interactive sessions, and file transfer. `DockerRuntimeClient` and `KubernetesRuntimeClient` implement that contract.

Kubernetes Pod IDs are formatted as `namespace/podName`. This makes IDs unique across namespaces. The `/container?id=...` endpoint requires an exact Kubernetes ID; Docker retains container-ID prefix matching. Internal node lookup also accepts a unique Pod-name prefix. Ambiguous or missing matches return an error rather than choosing an arbitrary Pod.

## Pod listing and SEED metadata

`listNodes()` calls the namespaced Pod list API with the configured namespace and optional label selector. Each Pod is exposed as a `RuntimeNode` with:

- `id`: `namespace/podName`;
- `name`: Pod name;
- `status`: Pod phase;
- `labels`: Kubernetes labels;
- `raw`: the original Pod plus a Docker-compatible `NetworkSettings.Networks` projection.

`Emulator.ParseKubernetesNodeMeta()` reads the full `org.seedsecuritylabs.seedemu.meta.*` metadata from Pod annotations. It also maps the `seedemu.io/asn`, `seedemu.io/name`, and `seedemu.io/role` labels as fallbacks. The API adds parsed SEED metadata to the existing `meta.emulatorInfo` response field and filters out objects without a SEED node name.

## Network data and current limitations

`listNetworks()` lists namespaced Multus `NetworkAttachmentDefinition` resources (`k8s.cni.cncf.io/v1`). It exposes only definitions carrying `org.seedsecuritylabs.seedemu.meta.name`, excluding CNI infrastructure definitions that are not SEED topology networks. The existing `/network` API enriches those entries with parsed SEED network metadata.

For each Pod, `NetworkSettings.Networks` is currently built from the Pod annotation `k8s.v1.cni.cncf.io/network-status`:

- entries marked `default: true` are skipped;
- `NetworkID` is set to the attachment name;
- the first reported IP has its CIDR suffix removed for `IPAddress`;
- `MacAddress`, interface name, and the original IP list are retained when reported.

This is the set of secondary interfaces the CNI status reports. It does not synthesize Docker-style attachments from SEED `meta.net.*` annotations, and Kubernetes does not expose Docker's `NetworkSettings` object. Therefore the network list may differ from Docker when the Pod's CNI status reports fewer attachments than the logical SEED topology. A missing `network-status` annotation or invalid JSON currently produces an empty network map.

The Network Attachment Definition CRD must be installed and the kubeconfig identity must be allowed to list it for `/network` to work. Pod listing can still succeed even if network-definition listing is unavailable, but the network endpoint will report the Kubernetes API error.

## Commands, interactive sessions, and file transfer

### One-shot Exec

`exec()` uses the Kubernetes Pod Exec API and returns collected stdout, stderr, and an exit code. Kubernetes `Failure` status sets exit code `1`. The implementation currently leaves the container-name argument unset for one-shot Exec, so multi-container Pod behavior follows the Kubernetes client/API's default container selection.

### Interactive console

Before opening or reusing a console, the runtime reads the Pod and verifies that it is `Running`. It selects the container named `main`, or the sole container if the Pod has exactly one. If neither rule selects a container, opening the session fails with an explicit error.

Interactive sessions carry the Pod UID as their runtime identity. `SessionManager` checks that identity before reusing a stored session; if the Pod was recreated under the same namespace/name, the old stream is destroyed and a new session is opened. Kubernetes sessions currently do not implement terminal resize.

### File transfer

`copyToNode()` streams a tar archive into `tar -x -C <targetPath>` through an interactive Pod Exec session. The current implementation does not wait for or validate the tar process exit status, and it opens the session with the interactive TTY default. This remains a limitation to address for robust transfer completion/error reporting.

## API compatibility

The runtime choice is exposed at `GET /runtime` as `{ kind: "docker" | "kubernetes" }`. Existing node and network routes continue to be used, including `/container`, `/network`, `/container/net`, and `/container/bgp`. API handlers call `RuntimeClient`; Kubernetes SDK calls are confined to `KubernetesRuntimeClient` and the Kubernetes metadata parser.

The response is a compatibility projection rather than a claim that a Pod is a Docker container. `raw` is Kubernetes Pod data with a small `NetworkSettings` projection, while common fields (`Id`, `Names`, `Labels`, `State`, `runtime`, and `meta.emulatorInfo`) are filled for existing consumers.

## Kubernetes permissions

Grant only the permissions needed in the configured namespace:

| Resource / subresource | Verb | Purpose |
|---|---|---|
| `pods` | `list` | Populate `/container` |
| `pods` | `get` | Resolve session identity and select the interactive target container |
| `pods/exec` | `create` | One-shot commands, console, and tar-based file transfer |
| `network-attachment-definitions.k8s.cni.cncf.io` | `list` | Populate `/network` |

No Kubernetes `watch` is currently used; node and network resources are queried on demand. Validate access with `kubectl auth can-i` using the same identity and namespace as the service.

## Operational checks

1. Verify that the configured kubeconfig is mounted and readable inside the service container.
2. Confirm API Server address, TLS trust, and credentials from the service container's network namespace.
3. Check Pod list/get and `pods/exec` permissions in `K8S_NAMESPACE`.
4. If `/network` is required, confirm the Multus CRD and Network Attachment Definition list permission.
5. Set a narrow `K8S_LABEL_SELECTOR` so unrelated Pods are not exposed as emulator nodes.
6. Use a disposable test namespace and Pod to validate command, console, network status, and file-transfer behavior before using runtime actions on production workloads.

## Implementation map

| Code | Responsibility |
|---|---|
| `emulator-service/src/runtime/types.ts` | Runtime-neutral interfaces |
| `emulator-service/src/runtime/index.ts` | Select Docker or Kubernetes adapter |
| `emulator-service/src/runtime/docker-runtime.ts` | Docker Engine implementation |
| `emulator-service/src/runtime/k8s-runtime.ts` | Pod, NAD, Exec, console, and file-transfer implementation |
| `emulator-service/src/utils/seedemu-meta.ts` | Docker-label and Kubernetes-annotation SEED metadata parsing |
| `emulator-service/src/utils/session-manager.ts` | Session reuse keyed by runtime identity |
| `emulator-service/src/api/v1/main.ts` | Runtime-neutral API response projection and routes |


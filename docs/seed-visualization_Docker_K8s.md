# seed-visualization Docker / Kubernetes 兼容适配设计说明书

—— emulator-service 与 traffic-observer-service 增量改造方案

> **实现状态说明（2026-12-18）**：本文包含原始设计与实施计划。`emulator-service` Kubernetes Runtime 的当前行为以 [emulator-service Kubernetes Runtime Adapter](emulator-service-kubernetes-runtime.md) 为准；尤其是 `NetworkSettings.Networks` 的 CNI 状态来源和当前限制。

## 第一部分：emulator-service 双运行时兼容设计

### 1. 背景和目标

当前 `seed-visualization` 采用 Docker Compose 部署，其中 `emulator-service` 提供仿真节点查询、命令执行、交互会话、文件传输等能力。现需使 **同一个 emulator-service Docker 容器** 可以通过环境变量在以下两种目标之间选择：

- **Docker 模式**：连接 Docker Engine，管理单机 Docker 中的仿真容器。
- **Kubernetes 模式**：通过 kubeconfig 访问 Kubernetes API Server，管理远程或本机集群中的仿真 Pod（可分布于多个 Worker 节点）。

此外，`traffic-observer-service` 需要兼容 Docker 单机本地 eBPF 采集和 Kubernetes 多 Worker 的分布式 eBPF 采集。**本阶段在各 Worker 宿主机直接运行原有 Go Collector 的改造版；后期再考虑以 DaemonSet 自动部署**。中心可视化服务仍由 Docker Compose 运行。

#### 1.1 明确边界

1. `seed-visualization` 的所有服务 **继续用 Docker Compose 部署**，包括 `emulator-service` 本身；**本阶段不把这些服务迁入 Kubernetes**。
2. 不使用 `docker compose -f ... -f ...` 多文件叠加的操作方式。仓库维护两份**完整、可独立运行**的 `compose.docker.yml` 和 `compose.k8s.yml`，用户选定后复制为 `docker-compose.yml`。
3. 两份 Compose 文件中，除 `seedemu_emulator_service` 的运行时/凭证差异，以及 `seedemu_traffic_observer_service` 的 **standalone / aggregator 运行职责**差异外，其他服务配置保持一致。
4. 优先复用已有 `RuntimeClient` 和两套实现，保持现有前端、API、WebSocket 与主要业务模块的兼容。
5. 本阶段不设计 Kubernetes Deployment、DaemonSet、Multus 或仿真拓扑跨宿主机编排；**多 Worker 的 eBPF 流量采集作为本次扩展范围**，但 Worker Agent 暂时用宿主机 Go 进程部署。
6. Docker 模式沿用 `traffic-observer-service` 的原有 standalone 工作方式。K8s 模式需引入多 Agent 事件汇聚与集中控制，不能仅靠切换 Docker/K8s API 完成。

#### 1.2 验收目标

- 选择 `compose.docker.yml` 后原有 Docker 管理功能正常。
- 选择 `compose.k8s.yml` 后，`emulator-service` 能通过有效 kubeconfig 访问集群并按指定 Namespace/标签列举仿真 Pod、Exec、打开会话、传输文件。
- 对外 REST / WebSocket 路径尽量不变，业务逻辑不直接调用 Dockerode 或 Kubernetes SDK。
- 配置错误、网络不通、RBAC 不足时有可识别的日志和错误。
- Docker 模式原有 `traffic-observer-service` 的本机 eBPF 抓包、过滤、WebSocket、pcap 功能保持可用。
- K8s 模式至少在两个 Worker 宿主机直接启动 Go Collector，能将仿真 Pod 流量发送到中心汇聚器，中心能够分发过滤设置、识别来源与故障节点。

### 2. 代码现状核对

当前上传工程的相关目录：

```text
seed-visualization/
├── docker-compose.yml
└── emulator-service/
    └── src/
        ├── config/env.ts
        ├── runtime/
        │   ├── types.ts
        │   ├── index.ts
        │   ├── docker-runtime.ts
        │   └── k8s-runtime.ts
        ├── api/v1/main.ts
        └── utils/
            ├── controller.ts
            ├── session-manager.ts
            ├── sniffer.ts
            └── submit-event.ts
```

已有实现的核心事实：

| 位置 | 当前实现 | 本次处理方式 |
|---|---|---|
| `runtime/types.ts` | 已有 `RuntimeClient`、`RuntimeNode`、`RuntimeNetwork`、`RuntimeSession` 等接口 | 保留并按需完善 |
| `runtime/index.ts` | `RUNTIME_BACKEND=k8s/kubernetes` 选择 Kubernetes；默认 Docker | 已实现；其他值当前会落到 Docker adapter |
| `runtime/docker-runtime.ts` | Dockerode，支持 list、Exec、Session、copyToNode | 作为兼容基线，避免无谓重写 |
| `runtime/k8s-runtime.ts` | 按 Namespace/selector 列 Pod；列出带 SEED 元数据的 NAD；支持 Pod Exec、交互会话和 tar 输入 | 已实现基础适配；交互会话选 `main` 或唯一容器，详见当前实现说明及已知限制 |
| `emulator-service/package.json` | 已声明 `@kubernetes/client-node` 依赖 | 检查版本与构建，无需再次引入独立客户端 |
| `docker-compose.yml` | `seedemu_emulator_service` 挂载 `/var/run/docker.sock`，映射 `7071:7071`，加入 `seed-visualization` 网络 | Docker 版保留；K8s 版仅替换该服务的认证挂载与运行时配置 |
| `traffic-observer-service` | 使用 `network_mode: host`、`privileged` 和 Docker Socket；采集、控制、事件上报同进程 | Docker 模式不改；K8s 模式新增中心 aggregator 与各 Worker 的 Go agent |

**注意**：运行时适配代码已实现不等于已在所有集群/CNI 上验证。尤其 Network Attachment Definition、Pod `network-status`、多容器 Exec 和 tar 传输行为需要在目标集群验证。当前行为及限制见[实现说明](emulator-service-kubernetes-runtime.md)。

### 3. 总体架构

```mermaid
%%{init: {"flowchart": {"useMaxWidth": true, "htmlLabels": true}} }%%
flowchart TB
    UI["InternetMap 等现有前端"] --> API["emulator-service（Docker Compose 容器）<br/>REST API / WebSocket / Controller"]
    API --> Runtime["RuntimeClient 统一接口"]
    Runtime --> Choice{"RUNTIME_BACKEND"}
    Choice -->|docker| Docker["DockerRuntimeClient<br/>Dockerode"]
    Choice -->|kubernetes / k8s| K8s["KubernetesRuntimeClient<br/>@kubernetes/client-node"]
    Docker --> Sock["/var/run/docker.sock"]
    Sock --> DNodes["本机 Docker 仿真容器"]
    K8s --> Config["KUBECONFIG（只读挂载）"]
    Config --> APIServer["Kubernetes API Server"]
    APIServer --> Pods["集群内仿真 Pods<br/>可以分布于多个 Worker"]
```

#### 3.1 核心原则

- **运行位置与管理对象独立**：`emulator-service` 始终是 Docker 容器，其管理对象可以是 Docker 容器或 Kubernetes Pod。
- **业务层只依赖抽象接口**：由 `createRuntimeClient()` 选择实现；禁止在 API Controller 中新增两套分支。
- **运行时选择在启动时确定**：切换配置应重新创建容器（`docker compose up -d --force-recreate`）；不要求运行期间热切换。
- **先保证兼容再扩展**：emulator-service 不改变已有 API 路径；traffic-observer 新增内部 Agent 协议，尽量保持前端调用入口和消息格式。

### 4. 部署配置设计

#### 4.1 文件组织与选择方式

```text
seed-visualization/
├── compose.docker.yml       # 完整 Docker 模式配置
├── compose.k8s.yml          # 完整 Kubernetes 模式配置
├── docker-compose.yml       # 用户复制出的生效配置
└── emulator-service/
```

Docker 模式：

```bash
cp compose.docker.yml docker-compose.yml
docker compose config
docker compose up -d --build
```

Kubernetes 模式：

```bash
cp compose.k8s.yml docker-compose.yml
docker compose config
docker compose up -d --build
```

在已有服务运行时切换运行时，建议重建 `emulator-service` 并检查日志：

```bash
docker compose up -d --force-recreate seedemu_emulator_service
docker compose logs -f seedemu_emulator_service
```

> 实施时两份 YAML **必须从项目当前完整 `docker-compose.yml` 复制产生**。以下仅展示差异服务片段，**不应将片段直接作为整份 Compose 覆盖原文件**。除 emulator-service 运行时切换及 traffic-observer 在 K8s 模式下的中心汇聚职责外，其余服务、网络和依赖关系尽量不修改。

#### 4.2 Docker 模式差异片段

```yaml
services:
  seedemu_emulator_service:
    environment:
      BACKEND_ENV: production
      RUNTIME_BACKEND: docker
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
```

- 保留 Docker Socket。
- 通过现有 Dockerode 访问 Docker Engine。
- 原有 `ports: ["7071:7071"]`、`networks: [seed-visualization]` 等保持不变。

#### 4.3 K8s 模式差异片段（推荐）

```yaml
services:
  seedemu_emulator_service:
    environment:
      BACKEND_ENV: production
      RUNTIME_BACKEND: kubernetes
      KUBECONFIG: /app/.kube/config
      K8S_NAMESPACE: ${K8S_NAMESPACE:-default}
      K8S_LABEL_SELECTOR: ${K8S_LABEL_SELECTOR:-}
    volumes:
      - ${KUBECONFIG_PATH:?Set KUBECONFIG_PATH to an existing file}:/app/.kube/config:ro
```

- **移除 `seedemu_emulator_service` 的 Docker Socket 挂载**；`traffic-observer-service` 的 K8s 模式将在后续章节单独定义，不能沿用依赖 Docker Socket 的本地 Collector 语义。
- `KUBECONFIG_PATH` 是 **Docker 宿主机上存在的 kubeconfig 文件绝对路径**（建议使用绝对路径）。
- `KUBECONFIG` 是容器内的固定路径，两个变量含义不同。
- `K8S_NAMESPACE` 为当前 K8s Adapter 查询 Pod 的 Namespace；当前实现只列举一个 Namespace。
- `K8S_LABEL_SELECTOR` 建议在实际部署时设置成限定仿真 Pod 的选择器，防止误将系统 Pod 作为仿真节点；具体键值须与真实 Pod 标签相符。
- K8s 模式仍保留 Docker Compose 的 bridge 网络和端口映射，不使用 `network_mode: host` 作为默认方案。

示例 `.env`（仅用于 Compose 环境替换，不是集群认证文件）：

```dotenv
KUBECONFIG_PATH=/home/your-user/.kube/seedemu-emulator.kubeconfig
K8S_NAMESPACE=seedemu
K8S_LABEL_SELECTOR=seedemu-managed=true
```

> 安全要求：kubeconfig 可能包含高权限凭证。**推荐专用最小权限 kubeconfig**，不要直接长期复用具有 cluster-admin 权限的管理员配置。路径仅在宿主机保存，容器只读挂载，不提交 Git。

#### 4.4 kubeconfig 文件的证书路径问题

某些 kubeconfig 文件包含 `certificate-authority: /etc/kubernetes/pki/ca.crt` 或 `client-certificate`、`client-key` 等绝对路径。**仅挂载一个 kubeconfig 文件可能不足以工作**。

推荐生成将证书内容嵌入配置的独立文件，并确认使用的是预期 context：

```bash
kubectl config view --raw --minify --flatten > /home/your-user/.kube/seedemu-emulator.kubeconfig
chmod 600 /home/your-user/.kube/seedemu-emulator.kubeconfig
```

该命令会包含当前 context 的认证材料。只有在确认该 context 权限符合最小权限要求后，才应将其交给服务；避免不加筛选地导出管理员凭证。

### 5. 部署在 Kubernetes Control Plane 宿主机时的网络访问

#### 5.1 结论

**可行**：即使 `emulator-service` 使用 Docker Compose 运行于 K8s Control Plane（Master）宿主机，也可以通过 kubeconfig 中的 API Server HTTPS 地址访问整个 K8s 集群。它不需要自身是 K8s Pod。

但关键条件是 **Docker 容器网络命名空间能路由到 kubeconfig `clusters[].cluster.server` 对应的地址和端口**，并通过 TLS 与认证授权。

```mermaid
%%{init: {"flowchart": {"useMaxWidth": true, "htmlLabels": true}} }%%
flowchart LR
    subgraph CP["K8s Control Plane 宿主机"]
        subgraph Docker["Docker bridge 网络"]
            ES["emulator-service 容器"]
        end
        API["API Server :6443"]
        ES -->|"HTTPS<br/>可路由的 Control Plane IP"| API
    end
    API --> W1["Worker 1 上的 Pods"]
    API --> W2["Worker 2 上的 Pods"]
    API --> W3["Worker 3 上的 Pods"]
```

#### 5.2 特别注意 `127.0.0.1`

- kubeconfig 示例：`server: https://192.168.140.128:6443`。若该地址在容器内可达且证书有效，可以直接使用。
- kubeconfig 若是 `server: https://127.0.0.1:6443`，**Docker bridge 模式下访问的是容器自身，不是宿主机**。应改用 API Server 可访问的宿主机/LB 地址（并保证证书包含相应 IP/DNS SAN），而非直接使用 host 网络。
- 集群使用负载均衡地址时也可以采用稳定的 API Server LB/DNS 名称。
- Control Plane 宿主机本身能访问 API Server，**不保证** Docker 容器内一定可达；防火墙、Docker 转发、路由、TLS 和代理配置都需验证。

#### 5.3 验证步骤

在 Control Plane 宿主机执行：

```bash
kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}'
```

检查 Docker 容器内的 TCP/HTTPS 连通性：

```bash
docker exec -it seedemu_emulator_service sh
# 容器内，按实际 API Server IP 替换：
curl -k --connect-timeout 5 https://192.168.140.128:6443/version
```

这里 `-k` **仅用于初步排查网络连通性**，不能证明证书有效或权限充足；正式 Kubernetes SDK 连接必须保留证书校验。若业务镜像未安装 curl，可用其他具有网络工具的测试容器并接入相同 Docker 网络来测试。

从同一挂载的 kubeconfig 验证权限，例如在宿主机运行：

```bash
KUBECONFIG=/home/your-user/.kube/seedemu-emulator.kubeconfig \
  kubectl auth can-i list pods -n seedemu
KUBECONFIG=/home/your-user/.kube/seedemu-emulator.kubeconfig \
  kubectl get pods -n seedemu
```

注意宿主机的 `kubectl` 测试不替代容器内网络测试。

### 6. Runtime 抽象与代码改造

#### 6.1 保留当前 RuntimeClient 接口

当前 `runtime/types.ts` 已定义：

```typescript
export type RuntimeKind = 'docker' | 'kubernetes';

export interface RuntimeClient {
    kind: RuntimeKind;
    listNodes(): Promise<RuntimeNode[]>;
    listNetworks(): Promise<RuntimeNetwork[]>;
    resolveNodeId(idOrPrefix: string): Promise<string>;
    exec(nodeId: string, cmd: string[], options?: RuntimeExecOptions): Promise<RuntimeExecResult>;
    openSession(nodeId: string, cmd: string[], options?: RuntimeExecOptions): Promise<RuntimeSession>;
    copyToNode(source: Readable, nodeId: string, targetPath: string): Promise<void>;
}
```

建议 **保持这组方法签名作为本阶段范围**；根据功能需要补齐目标容器选择、错误语义、Session 生命周期，不必先引入大量新的抽象。

#### 6.2 运行时选择

`runtime/index.ts` 已有 `createRuntimeClient()`；建议继续复用，并对未知环境变量值显式报错，而不是默默回退 Docker。参考策略：

```typescript
const backend = (env.RUNTIME_BACKEND || 'docker').toLowerCase();
if (backend === 'docker') return new DockerRuntimeClient(env);
if (backend === 'k8s' || backend === 'kubernetes') {
    return new KubernetesRuntimeClient({
        namespace: env.K8S_NAMESPACE || 'default',
        kubeconfig: env.KUBECONFIG,
        labelSelector: env.K8S_LABEL_SELECTOR || ''
    });
}
throw new Error(`Unsupported RUNTIME_BACKEND: ${backend}`);
```

> 该代码是建议调整的关键逻辑片段，并非完整文件替代。当前 `loadBackendEnv()` 会加载 `.env` 与 `.env.production`，同时保留原始进程环境变量值；Compose 明确传入的 `RUNTIME_BACKEND` 应作为优先配置。

#### 6.3 Docker Adapter

以现有 `docker-runtime.ts` 为准：`listContainers`、`listNetworks`、`container.exec`、交互 Exec、`putArchive`。功能和行为保持原样，运行 Docker 回归测试。

#### 6.4 Kubernetes Adapter 当前行为与后续完善

| 位置 | 当前实现 | 后续检查 / 限制 |
|---|---|---|
| `listNodes()` | 列出指定 Namespace/selector 下的 Pod，ID 为 `namespace/podName`，并解析 SEED annotations | 建议在部署时使用窄 selector |
| 节点网络 | 从 `k8s.v1.cni.cncf.io/network-status` 投影 secondary attachments 到 `NetworkSettings.Networks`；默认 attachment 跳过 | 只代表 CNI status 报告的接口；不会从 `meta.net.*` 合成缺失接口 |
| `listNetworks()` | 列出带 `org.seedsecuritylabs.seedemu.meta.name` annotation 的 namespaced NetworkAttachmentDefinition | 依赖 Multus CRD 和对应 RBAC；它不是 Docker Engine 的完整网络 Inspect |
| `exec()` | 使用 Pod Exec；Failure status 映射到退出码 1；container 参数未指定 | 多容器 Pod 的 one-shot Exec 选择行为需在目标环境验证 |
| `openSession()` | 要求 Pod 为 Running；选名为 `main` 的容器，否则仅接受单容器 Pod；返回 Pod UID 作为 session identity | K8s resize 当前未实现；需要在目标集群验证 TTY/断线行为 |
| Session reuse | 复用前重新读取 Pod UID；Pod 被同名重建时旧 session 被丢弃 | 确认部署代理/滚动更新下的交互行为 |
| `copyToNode()` | 通过交互 Exec 向 `tar -x -C <path>` 输入归档 | 当前不等待/校验 tar 退出状态，且沿用交互 TTY 默认值；传输完成验证仍需完善 |
| 资源变更 | 按请求调用 API，没有 Watch/Cache | 当前实现可保留；拓扑规模大时再评估缓存 |

#### 6.5 业务 API 不变的约束

```mermaid
%%{init: {"flowchart": {"useMaxWidth": true, "htmlLabels": true}} }%%
sequenceDiagram
    autonumber
    participant UI as 现有前端
    participant API as emulator-service API
    participant Runtime as RuntimeClient
    participant Back as Docker / K8s API
    UI->>API: GET /container（现有接口）
    API->>Runtime: listNodes()
    Runtime->>Back: 请求容器 / Pod 列表
    Back-->>Runtime: 运行时原始数据
    Runtime-->>API: RuntimeNode[]
    API-->>UI: 兼容现有响应
    UI->>API: WebSocket / Console 命令
    API->>Runtime: openSession() / exec()
    Runtime->>Back: Docker Exec / Pod Exec
    Back-->>Runtime: stdout / stderr / exit
    Runtime-->>API: 会话数据 / 结果
    API-->>UI: 保持原业务协议
```

- 优先在 Runtime Adapter 完成数据转换，不让上层出现散落的 `if (kubernetes)` 分支。
- 当前 `RuntimeNode.raw` 可以携带 Docker / Pod 原始结构，但**上层不应假定 `raw` 永远是 Dockerode.ContainerInfo**；需要逐项检查现有 API 是否直接读取 Docker 原生字段。
- `resolveNodeId()` 对 Docker 支持 ID 前缀、对 K8s 支持 `namespace/podName` / 名称前缀。应测试重名、歧义以及 Pod 重建后的情况。

### 7. kubeconfig 认证、权限和错误处理

#### 7.1 配置读取流程

```mermaid
%%{init: {"flowchart": {"useMaxWidth": true, "htmlLabels": true}} }%%
flowchart TD
    Start["docker compose up"] --> Env["读取 RUNTIME_BACKEND"]
    Env --> IsDocker{"docker?"}
    IsDocker -->|是| MountDocker["使用 /var/run/docker.sock"]
    MountDocker --> DClient["DockerRuntimeClient"]
    IsDocker -->|否，kubernetes| MountKube["读取 /app/.kube/config"]
    MountKube --> Check{ "API Server 可达<br/>证书/身份有效?" }
    Check -->|否| Failed["启动自检或首次请求明确报错"]
    Check -->|是| Perm{"Pod list / exec<br/>权限足够?"}
    Perm -->|否| Failed
    Perm -->|是| KClient["KubernetesRuntimeClient"]
    DClient --> Service["现有 REST / WebSocket 业务"]
    KClient --> Service
```

#### 7.2 权限要求

容器外使用 kubeconfig 时，认证由 kubeconfig 中的证书、令牌或 exec credential plugin 决定，**不是靠 Docker Socket，也不是靠 Pod ServiceAccount 自动获得权限**。

本阶段至少检查：

- 目标 Namespace 内：`pods` 的 `get/list`（以及后续可能需要的 `watch`）；
- `pods/exec`：与客户端使用方式相匹配的 `create`，某些连接方式也可能需要 `get`；
- 若使用额外查询 API，应增加对应的最小权限；
- 不要默认使用整个集群的管理员 kubeconfig。

若 kubeconfig 依赖 `exec` 插件（例如云平台 CLI）获取令牌，容器内还必须有相应命令与凭证；推荐生产部署使用更适合服务进程的专用认证方案。

#### 7.3 常见故障及处理

| 表现 | 可能原因 | 排查方式 |
|---|---|---|
| `ECONNREFUSED 127.0.0.1:6443` | kubeconfig 使用 localhost | 换成容器可达且证书有效的 API 地址 |
| `ETIMEDOUT` | 防火墙 / 路由 / API 不可达 | 在容器网络中检查目标 IP:Port |
| `x509` / 证书错误 | server 地址与 SAN 不匹配、CA 不完整 | 校验 kubeconfig CA、server 地址和证书 |
| `Unauthorized (401)` | 凭证无效、过期或依赖外部登录 | 核对 kubeconfig 身份机制 |
| `Forbidden (403)` | RBAC 不足 | `kubectl auth can-i ...` |
| `ENOENT` / 配置文件不存在 | 宿主机路径或挂载错误 | `docker compose config`、容器内 `ls` |
| 获取到无关 Pod | Namespace / 标签选择器过宽 | 收紧 `K8S_NAMESPACE` 与 `K8S_LABEL_SELECTOR` |
| 拷贝文件损坏 | 使用 TTY 传输 tar 或未等待退出 | 禁用 TTY，增加完成/退出码校验 |

### 8. emulator-service 功能与兼容性测试

| 用例 | Docker 模式 | K8s 模式 | 判定标准 |
|---|---|---|---|
| 服务启动 | Socket 挂载 | Kubeconfig 挂载 | 服务正常启动，模式日志正确 |
| 列出节点 | Docker Container | 目标 Namespace 仿真 Pod | 符合标签范围、无重复 |
| 节点 ID 匹配 | 容器 ID 前缀 | Pod 名称/限定 ID | 歧义能明确报错 |
| 执行命令 | Docker Exec | Pod Exec | stdout/stderr/退出码准确 |
| 交互终端 | Docker 会话 | Pod 会话 | 可交互、断开后释放资源 |
| 文件传输 | Docker putArchive | 非 TTY tar | 传输内容一致并确认完成 |
| 网络接口 | Docker Network 列表 | SEED NAD 列表和 Pod CNI `network-status` secondary attachments | 记录 CNI 差异；网络列表不保证与 Docker 接口一一等价 |
| API 兼容 | 原有路径 | 原有路径 | 关键业务响应兼容 |
| 无效 kubeconfig | 不适用 | 连接失败 | 有明确错误，不退回 Docker |
| 未授权 kubeconfig | 不适用 | 403 | 错误可定位 |
| 多 Worker Pod | 不适用 | 跨 Worker 列举/Exec | 无须在每台 Worker 部署 emulator-service |
| 原有其他服务 | 保持不变 | 保持 Docker 部署 | Compose 中配置不意外改变 |

建议在切换前保留现有 Docker 模式的集成测试作为回归基线；K8s 模式增加对虚拟集群（如 kind）或真实测试集群的连通性与 Exec 测试。对真实生产集群执行命令前，先使用专用测试 Namespace 和测试 Pod。

### 9. emulator-service 实施步骤

1. **复制当前完整 Compose**：生成 `compose.docker.yml` 和 `compose.k8s.yml`，只修改后者中 `seedemu_emulator_service` 的运行时环境变量与认证挂载。
2. **选择 kubeconfig**：准备最小权限 kubeconfig，确保 Docker 容器内可访问 API Server，并检查 CA/TLS 与认证。
3. **完善 K8s Adapter**：重点修改容器选择、Exec 退出码、交互流关闭、tar 文件传输；先不扩大接口范围。
4. **校对现有 API**：识别上层是否依赖 Docker 特有字段；必要时在 Adapter 内转为统一数据。
5. **双模式回归测试**：先 Docker，再 K8s；覆盖 Console、命令、文件和异常场景。
6. **文档化切换流程**：通过复制完整 YAML 切换，并重建 emulator-service；保留回滚路径。

#### 9.1 回滚

```bash
cp compose.docker.yml docker-compose.yml
docker compose config
docker compose up -d --force-recreate seedemu_emulator_service
```

前提是当前 Docker 宿主机拥有正常 Docker Engine 和可用的仿真 Docker 容器。回滚只切换管理后端，不会自动迁移或创建仿真资源。

### 10. emulator-service 决策与待确认项

#### 已确定

- `emulator-service` 始终使用 Docker Compose 部署；
- 使用 `RUNTIME_BACKEND` 选择 Docker / Kubernetes；
- 维护两份完整 YAML，复制所选文件为 `docker-compose.yml`；
- Docker 模式使用 Docker Socket；K8s 模式使用 kubeconfig，通过 Kubernetes API Server 管理整个集群；
- 可以部署在 K8s Control Plane 宿主机上，但容器内仍需验证 API Server 可达；
- 本阶段不迁移其他 `seed-visualization` 服务，也不改造跨 Worker 仿真数据面。

#### 实施时需要落实

1. 实际集群的 API Server 地址、TLS SAN、kubeconfig 凭证机制；
2. 仿真 Pod 所在 Namespace 及可用于筛选的标签；
3. 一个 Pod 是否可能包含多个容器，以及应指定哪个仿真容器；
4. 现有 API 消费者对 `RuntimeNode.raw` / 网络列表的 Docker 特有假设；
5. K8s 适配器所使用的 SDK 版本对应 Exec 连接/退出码的具体行为。

## 第二部分：traffic-observer-service 多机流量观测设计

### 1. 目标与实施边界

- **不改变运行位置**：`seed-visualization` 中心服务仍通过 Docker Compose 在管理机（可以是 K8s Control Plane 宿主机）启动。
- **Docker 模式**：原 `seedemu_traffic_observer_service` 保持 `standalone`，本机发现 Docker 容器 veth、加载 eBPF、提供控制 API 和事件输出。
- **K8s 模式（本阶段）**：`seedemu_traffic_observer_service` 在中心运行 **aggregator**，不再将本机 eBPF 当作整个集群的采集来源；在每台需要观测的 Worker **直接运行 Go Collector Agent**，不使用 DaemonSet，也不要求 Worker 安装 Docker。
- **未来阶段**：把同一个 Agent 以 Kubernetes DaemonSet 部署，保持 Agent 与 aggregator 的通信协议不变。
- Agent 按**每台 Worker 一个**部署，**不是每个 Pod 一个**。如果 CNI 采集路径特殊，应按实际网络实现评估附着点。

### 2. 现有源码与可复用部分

| 路径 | 已有能力 | 本次处理 |
|---|---|---|
| `traffic-observer-service/cmd/collector/main.go` | 单进程完成采集、控制 HTTP、sink 和 pcap | 保留 standalone；拆出可复用 collector 与 aggregator 启动路径 |
| `internal/config/config.go` | `TRAFFIC_*`、`DOCKER_SOCKET_PATH`、`EMULATOR_SERVICE_TRAFFIC_URL` | 增加模式、发现后端、Agent ID 与中心 URL 等配置 |
| `internal/dockeriface/` | Docker API → PID / 网络命名空间 → 宿主 veth | 保留 Docker 实现，新增 K8s/Worker 本地发现实现 |
| `internal/ifacemanager/manager.go` | 通过 `dockeriface.Discover` 生成接口映射，重新附着 probe | 将发现入口抽象为接口；保留手动刷新能力 |
| `internal/probe/`、`bpf/` | TC/eBPF、ring buffer | 优先复用；根据真实 CNI 验证 TC 附着点 |
| `internal/filter/` | 解析过滤规则并写入 eBPF Map | 保留；新增中心向多个 Agent 分发过滤规则 |
| `internal/sink/sink.go` | WebSocket Sink 将事件发往 URL | 可复用事件发送逻辑，但需增加重连、队列与身份识别 |
| `internal/control/server.go` | `/filter`、`/healthz`、`/ws/packets`、`/pcap`、`/interfaces` | Docker 保持原行为；中心模式将请求聚合/分发到 Agent |
| `internal/pcaprecorder/` | 本地 pcap/JSON 录制 | Docker 保留；K8s 先采用各 Agent 本地录制并记录所在节点，集中下载另列后续增强 |

**特别说明**：已有 `sink.New()` 只在初始化时拨一次 WebSocket，发送失败时记录错误；**没有可靠的自动重连/缓冲机制**。现有 `PacketHub` 也只广播当前进程本地采集的事件。**不能把这些现有能力误认为已经实现了多 Worker 聚合**。

### 3. 总体架构图

```mermaid
%%{init: {"flowchart": {"useMaxWidth": true, "htmlLabels": true}} }%%
flowchart TB
    UI["现有可视化前端"] --> ES["emulator-service<br/>Docker Compose"]
    ES --> AG["Traffic Aggregator<br/>Docker Compose 管理机"]
    AG --> UI
    subgraph K8s["Kubernetes 仿真集群"]
      subgraph WA["Worker A"]
        PA["仿真 Pods"] --> EA["Go Collector Agent<br/>本机 eBPF"]
      end
      subgraph WB["Worker B"]
        PB["仿真 Pods"] --> EB["Go Collector Agent<br/>本机 eBPF"]
      end
      subgraph WC["Worker C"]
        PC["仿真 Pods"] --> EC["Go Collector Agent<br/>本机 eBPF"]
      end
    end
    EA -->|"持续上报流量事件"| AG
    EB -->|"持续上报流量事件"| AG
    EC -->|"持续上报流量事件"| AG
    AG -.->|"过滤器 / 刷新 / 状态指令"| EA
    AG -.->|"过滤器 / 刷新 / 状态指令"| EB
    AG -.->|"过滤器 / 刷新 / 状态指令"| EC
```

图中的中心和 Agent 双向通信可以在**同一条由 Agent 主动建立的 WebSocket 连接**中实现：上行推送事件，下行接收控制命令与确认，避免为每台 Worker 开放入站 `19092` 端口。这里是**新增协议设计**，不是现有 Sink 已支持双向控制。

### 4. 三种运行职责

| `TRAFFIC_MODE` | 运行地点 | 行为 | 现阶段 |
|---|---|---|---|
| `standalone` | Docker 单机管理机 | 原有本地探测、过滤、录制和 HTTP/WS | 保留并作为默认值 |
| `agent` | K8s Worker 宿主机 | 本地接口发现与 eBPF，向中心连接/上报，接收控制 | **本阶段新增** |
| `aggregator` | 管理机 Docker Compose | 维持 Agent 连接、汇聚事件、分发命令、向现有前端提供接口 | **本阶段新增** |

`TRAFFIC_RUNTIME=docker|kubernetes` 用于选择**采集对象和网络接口发现后端**；`TRAFFIC_MODE` 决定进程职责。两者不能混用为同一个含义：中心 `aggregator` 不执行本地 Kubernetes eBPF 探测。

### 5. 网络接口发现：运行时抽象

```go
// 设计接口示例，非可直接替换的完整源码。
type InterfaceInfo struct {
    HostIfName  string
    HostIfIndex int
    Namespace   string
    PodName     string
    PodUID      string
    ContainerID string
    NodeName    string
    NetworkName string
}

type InterfaceDiscoverer interface {
    Discover(ctx context.Context) ([]InterfaceInfo, error)
}
```

建议新增：

```text
traffic-observer-service/internal/
├── discovery/
│   ├── types.go
│   ├── docker.go            # 包装现有 dockeriface.Discover
│   └── kubernetes.go        # Worker 本地 Pod/接口发现
├── agent/                   # Agent 与中心的连接/控制协议
├── aggregator/              # Agent 注册、事件转发、命令分发
└── ifacemanager/            # 改为依赖 InterfaceDiscoverer
```

K8s Agent 的接口发现需要**同时结合两类数据**：

1. **集群元数据**：Pod UID、Namespace、Pod 名称、`spec.nodeName`、仿真标识/标签；可以由中心通过 K8s API 取得并同步给 Agent，也可以让 Agent 使用受限凭证查询。**初期推荐由已有 `emulator-service`/中心查询，再下发 Worker 相关元数据，减少 Worker 分发 kubeconfig 的需求**。
2. **本机内核/容器运行时信息**：通过网络命名空间、接口 `ifindex/iflink`、CRI/containerd 元数据或实际 CNI 机制查到 eBPF 的准确附着接口。Kubernetes API **不会直接返回可供 TC 附着的宿主机 veth 清单**。

关键限制：不能假定所有 CNI 都是标准 veth。对 macvlan、ipvlan、OVS、Overlay 等场景，需验证接口名称、方向、封装位置和实际流量路径。**优先以目标 K8s 集群实际采用的 CNI 为依据实现**。

当 Pod 新增、重建、迁移或网络接口变化时，当前阶段可先采用手动 `/interfaces` 刷新或 Agent 周期性重新发现，后期再引入 K8s Watch。接口映射过期时，应解除旧 eBPF 附着并更新映射。

### 6. 事件模型、汇聚与去重

现有 `event.Packet` 已有 `containerName`、`sourceNodeName`、`destNodeName`、`sourceIp`、`destIp`、`flowId`、`packetId` 等字段，优先保持这些字段的含义与前端兼容。新增**可选**来源信息：

```json
{
  "timestamp": "2026-11-12T07:00:00Z",
  "sourceIp": "10.150.0.71",
  "destIp": "10.151.0.71",
  "ipProtocol": "icmp",
  "sourceNodeName": "as150-router",
  "observer": {
    "runtime": "kubernetes",
    "agentId": "worker-01",
    "hostName": "worker-01",
    "namespace": "seedemu",
    "podName": "as150-router-pod",
    "podUid": "example-uid",
    "ifName": "veth-example"
  }
}
```

以上是**目标事件结构示例**，非当前 `Packet` 自动生成的字段。

建议 Agent 上行消息增加 `agentId`、`sequence`、`observedAt`、`event`，Aggregator 维护连接状态并向前端转发兼容事件（必要时移除内部包装层）。

- 同一数据包在多个节点出现是**路径观测信息**，不能简单按 `packetId` 全局去重；该字段在不同事件类型下也未必是全局唯一值。
- 用 `agentId + 单连接/启动 epoch + sequence` 标识采集事件；前端仍可使用原有 `flowId/packetId` 作业务相关性关联。
- 多主机使用 NTP/chrony 同步时间，并保留源时间、接收时间；不能仅以到达顺序判定跨主机真实转发顺序。
- Agent 断线时设置有界缓存与丢弃计数，不无限缓冲报文；重新连接时发送状态、当前过滤器版本。

### 7. 控制协议：保留前端入口，中心分发

当前独立 Collector 的控制接口：`GET/PUT /filter`、`GET/PUT /pcap`、`GET/PUT /interfaces`、`GET /healthz`、`GET /ws/packets`。在 Kubernetes Aggregator 模式建议保留相同的前端控制入口，由中心进行分发/聚合。

```mermaid
%%{init: {"flowchart": {"useMaxWidth": true, "htmlLabels": true}} }%%
sequenceDiagram
    autonumber
    participant UI as 前端
    participant EM as emulator-service / API 代理
    participant AG as Aggregator
    participant A as Worker A Agent
    participant B as Worker B Agent
    UI->>EM: PUT /filter {filter:"icmp"}
    EM->>AG: 转发过滤规则
    AG->>A: SetFilter(version, expr)
    AG->>B: SetFilter(version, expr)
    A-->>AG: Ack(应用成功/失败)
    B-->>AG: Ack(应用成功/失败)
    AG-->>EM: 汇总应用状态
    EM-->>UI: 返回汇总结果
    A->>AG: PacketEvent(agentId, sequence, payload)
    B->>AG: PacketEvent(agentId, sequence, payload)
    AG-->>UI: 通过现有事件链路转发
```

**兼容性约束**：原 `/filter` 只管理单个 eBPF Map；多 Worker 时必须明确“成功”语义。推荐返回每个 Agent 的结果和总体 `applied/partial/failed`，或者为了不破坏旧响应格式，原接口保留 `{filter: ...}` 并另设状态接口。**不得在部分 Worker 更新失败时默默宣称全局成功**。

`/pcap` 当前按本机文件生成 pcap/JSON；K8s 阶段建议先实现每个 Agent 本地录制和中心返回各节点录制状态，不承诺已经支持自动合并、跨节点全局顺序、集中下载。`/interfaces` 返回按 Worker 分组的状态，前端旧接口可保留兼容摘要。

### 8. 配置设计（建议新增，非当前已有）

| 环境变量 | Docker 单机 | K8s 中心 | Worker Go Agent |
|---|---|---|---|
| `TRAFFIC_MODE` | `standalone` | `aggregator` | `agent` |
| `TRAFFIC_RUNTIME` | `docker` | `kubernetes` | `kubernetes` |
| `TRAFFIC_CONTROL_ADDR` | `:19092` | `:19092` | 建议 `127.0.0.1:19092`（本地调试） |
| `DOCKER_SOCKET_PATH` | `/var/run/docker.sock` | 不使用 | 不使用 |
| `TRAFFIC_AGGREGATOR_URL` | 不使用 | 不使用 | `wss://<中心地址>/agent/ws` 等（新协议端点） |
| `TRAFFIC_AGENT_ID` | 可选 | 不使用 | Worker 唯一标识 |
| `TRAFFIC_INTERFACES` | 继续支持 | 不使用 | 可用作指定接口/初期验证 |
| `TRAFFIC_FILTER` | 现有默认规则 | 中心期望规则 | 以中心下发规则为准 |
| `TRAFFIC_PCAP_OUTPUT_DIR` | `/data/pcap` | 中心可选目录 | Worker 本地录制目录 |

`TRAFFIC_AGGREGATOR_URL`、`TRAFFIC_AGENT_ID`、`TRAFFIC_MODE`、`TRAFFIC_RUNTIME` 为**设计新增配置**。示例 URL 中域名/路径必须与新增接收端实现一致，不能直接把旧的单向 `EMULATOR_SERVICE_TRAFFIC_URL` 视作带控制能力的 Agent 协议。

### 9. Docker Compose 文件差异（示意，必须嵌入完整配置）

**Docker 模式**：`compose.docker.yml` 中 `traffic-observer` 的 `privileged`、`pid: host`、`network_mode: host`、Docker Socket 和 eBPF 文件系统保持原样。PCAP/JSON 保存在容器内 `/data/pcap`，不挂载到主机目录；删除或重建容器后文件可能丢失。仅可显式补充：

```yaml
services:
  seedemu_traffic_observer_service:
    environment:
      TRAFFIC_MODE: standalone
      TRAFFIC_RUNTIME: docker
```

**K8s 模式**：`compose.k8s.yml` 中同名中心服务改为聚合职责，**没有必要在中心继续获取宿主机 eBPF 权限**，去掉旧的 `privileged`、`pid: host`、Docker Socket、`/sys/kernel/debug` 和 `/sys/fs/bpf` 挂载，保留现有前端/业务对 `19092` 的访问路径。以下只表达关键差异；由于原项目中心服务使用 `network_mode: host`，可在当前阶段为了保持 19092 访问不变而暂时继续使用 host 网络，但**这不等于中心还需加载 eBPF**：

```yaml
services:
  seedemu_traffic_observer_service:
    network_mode: host
    environment:
      TRAFFIC_MODE: aggregator
      TRAFFIC_RUNTIME: kubernetes
      TRAFFIC_CONTROL_ADDR: ':19092'
    # 不挂载 docker.sock；不需要 privileged: true / pid: host
    # 不需要 /sys/fs/bpf、/sys/kernel/debug 挂载
```

> **重要**：现有 `cmd/collector/main.go` 启动即加载 eBPF；在新增 aggregator 启动路径之前，不能直接照上述配置启动并指望中心工作。实现 `TRAFFIC_MODE=aggregator` 后才移除这些权限与挂载。

### 10. Worker 上直接运行 Go Collector（当前阶段）

推荐先在一个 Worker 验证，再扩展到所有需要监控的 Worker。示例为**部署意图**，需要在 Agent 代码具备相应参数、具备 eBPF 对象文件、并验证运行时权限后使用：

```bash
# Worker 1：先完成编译、文件部署和 CNI 接口发现验证
sudo env \
  TRAFFIC_MODE=agent \
  TRAFFIC_RUNTIME=kubernetes \
  TRAFFIC_AGENT_ID=worker-01 \
  TRAFFIC_AGGREGATOR_URL=wss://192.168.140.128:19092/agent/ws \
  TRAFFIC_CONTROL_ADDR=127.0.0.1:19092 \
  EBPF_OBJECT=/opt/seedemu/packet_trace.bpf.o \
  /opt/seedemu/traffic-collector
```

- 上述 IP 和 TLS URL **仅为示例**；如果中心尚未配置 TLS，应先通过可信内网/受限端口进行开发验证，再部署带认证与加密的链路。不得在未启用 TLS 的 HTTP 服务上直接使用 `wss://`。
- Collector 要有加载和附着 eBPF 的适当内核权限；最初可使用 root 做封闭测试，生产应收敛到所需 capabilities、限制监听地址，并保护 Agent 控制通道。
- 与 Docker 容器不同，**宿主机 Go 进程不需要挂载 docker.sock**；它直接访问本机接口和受限的本机运行时信息。
- Go 二进制和 BPF `.o` 的编译部署、ABI/内核兼容、接口发现实现及进程管理需要在本阶段完成；推荐使用 `systemd` 管理 Worker Agent，配置 Restart、日志和启动依赖。
- 不能在未经 CNI 验证时假设 `TRAFFIC_INTERFACES=eth0` 就等于捕获全部 Pod 流量；应选择仿真对应的实际附着点。

#### Worker Agent 的 systemd 模板（待实现 Agent 模式后使用）

```ini
[Unit]
Description=SEED Traffic Observer Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=/etc/seedemu/traffic-agent.env
ExecStart=/opt/seedemu/traffic-collector
Restart=on-failure
RestartSec=3
LimitMEMLOCK=infinity

[Install]
WantedBy=multi-user.target
```

初期调试用 `sudo` 运行；正式部署请为 Service 指定最小必要权限，特别是 eBPF/TC、读取宿主机接口及命名空间所需能力。`LimitMEMLOCK` 并不替代权限校验。不得将中心控制端口无认证地暴露在公网。

### 11. 后期 DaemonSet 演进

```mermaid
%%{init: {"flowchart": {"useMaxWidth": true, "htmlLabels": true}} }%%
flowchart LR
    A["阶段一<br/>Worker 宿主机 Go 进程"] --> B["稳定 Agent 协议<br/>接口发现 + eBPF"]
    B --> C["阶段二<br/>DaemonSet 自动部署"]
    C --> D["自动覆盖目标 Worker<br/>滚动更新 / 故障恢复"]
    B --> E["Docker Compose 中心 Aggregator"]
    C --> E
```

未来 DaemonSet 仅改变 Agent 的**部署与生命周期管理**；`collector`、`discovery`、`agent` 业务代码和 Aggregator 应尽量复用。需要配置合适的 Node Selector/Tolerations、host 可见接口/命名空间与权限；不在本期编写 Kubernetes DaemonSet Manifest。

### 12. 当前阶段实施与测试计划

**开发实施顺序**：

1. 先保证 standalone 模式完整回归；抽取通用 Collector 核心，不破坏 `cmd/collector/main.go` 的原有工作方式。
2. 增加 `TRAFFIC_MODE`，实现 `aggregator` 的独立启动路径和 Agent 消息协议；建立 Agent 注册、心跳、重连、事件转发。
3. 实现 `InterfaceDiscoverer`，先在目标 Worker/CNI 上验证 Pod ↔ veth/附着点 ↔ ifindex 的映射；从本地 Go 进程捕获所需流量。
4. 将接口发现、过滤器和 eBPF 控制封装为 `agent` 模式；接入 aggregator 的配置下发和回执。
5. 修改 `compose.k8s.yml` 中 `seedemu_traffic_observer_service` 的职责及权限挂载；两份完整 Compose 继续用复制方式选择。
6. 在至少两台 Worker 上运行 Go Agent，验证跨节点事件汇聚与前端兼容；最后再考虑 systemd 自动启动与安全收敛。

| 测试场景 | 预期结果 |
|---|---|
| Docker standalone 回归 | `/filter`、`/interfaces`、`/pcap`、`/ws/packets` 均可用 |
| Worker A 单机 eBPF | 正确捕获该 Worker 上目标仿真 Pod 流量 |
| Worker A + B | 中心收到两台 Worker 来源明确的事件 |
| 过滤器下发 | 每个 Agent 分别反馈成功/失败，部分失败不误报全局成功 |
| Agent 断网并重连 | 中心标记离线；重连后恢复采集，丢包有统计 |
| Pod 重建/迁移 | 重新发现接口并解除旧附着，映射和宿主机属性更新 |
| 重复路径观测 | 多节点事件保留来源，不错误去除路径上的多次观测 |
| 端口 19092 | 前端/现有代理仍连接中心，Worker 无需向前端暴露端口 |
| pcap | Docker 原有录制功能保留；K8s Agent 本地录制状态可按节点查询 |
| 权限/安全 | Agent 接口、中心入口受控；无多余 Docker Socket 暴露 |

### 13. 已知风险与取舍

- **节点本地进程的运维成本**：当前阶段需要逐台部署/启动、更新和排障；这是暂不采用 DaemonSet 的明确代价。
- **接口发现因 CNI 而异**：必须以目标集群实际 CNI、网络命名空间和附着点进行验证，不能只靠 Kubernetes API。
- **多机实时流量量级**：中心需要有界队列、连接限流、掉线检测、统计；大量包事件不适合无限内存缓存。
- **时钟误差与流量重复观察**：保留观测来源、时间和顺序标识，不能仅凭接收时序绘制绝对准确的跨节点路径。
- **安全**：eBPF Agent 的宿主机权限敏感；中心控制面必须有认证授权，不应使用原 `/filter` 的开放跨域策略直接暴露公网。
- **原有前端兼容性**：前端已有 WebSocket/过滤器控制协议应通过 aggregator 保持兼容；如果新的多节点结果需要显示部分成功，则设计扩展状态字段。

## 第三部分：联合部署、验收与结论

### 1. 统一部署切换与回滚

保留两份**完整**的 Compose 文件：

```bash
# Docker 单机仿真与本地 traffic-observer
cp compose.docker.yml docker-compose.yml
docker compose config
docker compose up -d --build

# Kubernetes 仿真 Pods 管理 + 远端 Worker Go Agents
cp compose.k8s.yml docker-compose.yml
docker compose config
docker compose up -d --build
```

切换 K8s 模式前，需先准备 kubeconfig 并验证中心到 K8s API Server、各 Worker 到 aggregator 的网络通路；`compose.k8s.yml` 不会自动部署 Worker Go Agent。**Docker Compose 切换只影响管理/观测服务，不会自动创建或迁移仿真资源。**

K8s 观测回滚：停用各 Worker Agent（systemd 或手工进程），再恢复 Docker 模式 Compose；必要时清理 Agent 在宿主接口上建立的 eBPF 附着，避免残留观测程序。

### 2. 分阶段交付与验收

| 阶段 | 范围 | 核心交付 |
|---|---|---|
| A | emulator-service Docker/K8s 运行时选择 | 两套完整 Compose；K8s kubeconfig 接入；Runtime 回归 |
| B | traffic-observer 代码重构 | standalone 无回归；新增 agent/aggregator；统一事件及控制协议 |
| C | Worker 宿主机 Go Agent | 指定 K8s CNI 接口发现；至少两台 Worker 流量汇聚；过滤器下发 |
| D（后续） | DaemonSet 自动部署 | 复用 Agent 镜像/协议，将人工逐机部署改为 K8s 自动部署 |

本阶段完成标准是：**中心所有现有服务仍由 Docker Compose 部署；Docker 单机观察不受影响；K8s 多机仿真 Pod 的流量由对应 Worker 的本机 eBPF Agent 采集，经中心 aggregator 统一提供给现有可视化。**

### 3. 最终结论

本方案是**保持现有 Docker Compose 中心部署方式的增量兼容性改造**。`emulator-service` 适配两类运行时；`traffic-observer-service` 在 Kubernetes 模式新增分布式采集，而不是将现有整个可视化系统迁入 Kubernetes。核心分为三部分：

1. **部署配置层**：`compose.docker.yml`（Socket）与 `compose.k8s.yml`（kubeconfig）二选一复制为 `docker-compose.yml`。
2. **运行时访问层**：复用 `RuntimeClient`，分别由 `DockerRuntimeClient` 和 `KubernetesRuntimeClient` 完成相同业务能力。
3. **流量观测层**：Docker 模式保持本地 Go+eBPF standalone；K8s 模式由各 Worker 的 Go Agent 本地采集，中心 aggregator 聚合事件、控制过滤和对接原前端。

**对于 emulator-service 的 K8s 模式，`/var/run/docker.sock` 无须替换为其他 Socket，改用 kubeconfig + Kubernetes API Server。对于 traffic-observer 的 K8s 模式，远端 eBPF 必须在对应 Worker 上本机运行；本阶段直接运行 Go Agent，未来再迁移到 DaemonSet。**

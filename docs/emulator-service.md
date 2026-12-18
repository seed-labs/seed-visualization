# emulator-service

`emulator-service` 是仿真器 API 总服务，负责和 Docker / Seed Emulator 节点交互，并向前端提供容器、网络、终端、sniffer、插件等通用 API。

## 职责

- 查询和过滤 Seed 容器节点。
- 获取容器、网络、网卡、会话等信息。
- 提供 InternetMap-Toplogy、InternetMap-Geographic 和 InternetMap-Satellite 前端共用的仿真器 API。
- 为 `traffic-observer-service` 提供容器与网卡映射所需的容器元数据来源。

## 调用关系

```mermaid
%%{init: {"flowchart": {"useMaxWidth": true, "htmlLabels": true}} }%%
flowchart LR
  IM["InternetMap-Toplogy"]
  SAT["InternetMap-Satellite"]
  TO["traffic-observer-service"]
  API["emulator-service API"]
  Docker["Docker API<br/>/var/run/docker.sock"]
  Seed["Seed containers / networks"]

  IM -->|"容器 / 网络 / 操作"| API
  SAT -->|"GET /container"| API
  TO -->|"容器元数据 / PID / labels"| Docker
  API --> Docker
  Docker --> Seed
```

## Docker

- 目录：`emulator-service/`
- 容器名：`emulator-service`
- 默认端口：`7071`
- 挂载：`/var/run/docker.sock`

## Kubernetes Runtime

`emulator-service` 通过 `RUNTIME_BACKEND` 选择 Docker 或 Kubernetes Runtime。Kubernetes 模式下，服务通过 kubeconfig 访问指定 Namespace 中的 Pod，并将 Pod 信息映射到现有容器 API；Pod 网络信息来自 CNI 的 `network-status` 注解，具体行为、配置、权限要求和已知限制见 [Kubernetes Runtime 适配说明](./emulator-service-kubernetes-runtime.md)。

Docker 与 Kubernetes 的整体兼容设计及实施状态见[Docker / Kubernetes 兼容适配设计说明](./seed-visualization_Docker_K8s.md)。

## 测试覆盖

Mermaid 测试覆盖图见 [emulator-service-testing.md](./test/emulator-service-testing.md)。

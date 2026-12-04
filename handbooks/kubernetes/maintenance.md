## 评估能否转移负载

节点维护前先确认当前上下文、目标节点和其他节点的剩余容量。注意单副本应用、本地存储、控制平面节点、DaemonSet 和 PDB。单节点练习集群通常没有可供重调度的节点，可用于看状态，不适合演练业务无损迁移。

```bash
kubectl config current-context
kubectl get nodes -o wide
kubectl get pods -A --field-selector spec.nodeName=NODE_NAME -o wide
kubectl get pdb -A
```

将 `NODE_NAME` 替换成计划维护的测试节点实际名称。先核对关键服务有可用副本和明确的回退方式。

## 停止调度并驱逐工作负载

有可用的替代节点，且确认迁移影响可接受后，才执行以下步骤。

```bash
kubectl cordon NODE_NAME
kubectl drain NODE_NAME --ignore-daemonsets --timeout=5m
```

`cordon` 将节点标记为不可调度，已有 Pod 继续运行。`drain` 请求驱逐适用的 Pod，并等待其退出。被 DaemonSet 管理的 Pod 会保留。如果驱逐受 PDB、未被控制器管理的 Pod 或 `emptyDir` 阻止，应先核实原因和数据影响，再决定是否另行处理。

## 恢复调度并验证

维护完成、节点重新就绪后恢复调度。

```bash
kubectl get node NODE_NAME
kubectl uncordon NODE_NAME
kubectl get pods -A -o wide
```

最后用真实业务请求检查关键服务，确认副本数、探针与错误率恢复预期。恢复调度之后，已迁移的 Pod 通常由各自控制器继续管理，是否重新分布取决于后续调度或重建。

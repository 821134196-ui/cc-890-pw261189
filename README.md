# BlockLab：文件块设备调度与长尾下钻

用一个普通文件模拟块设备，把**顺序读、随机写、主动刷盘（`fsync`）**建成独立操作；同一份确定性工作负载分别交给多个可切换调度器重放。报告把每个操作拆成：

```text
submitted_ms          提交 / 进入队列
        │  queue_ms
        ▼
dispatched_ms         调度器派发，设备开始处理（= device_start_ms）
        │  service_ms = 基础设备服务 + 局部性/打断惩罚
        ▼
device_end_ms         文件 pread/pwrite/fsync 与虚拟设备处理结束
        │  completion_phase_ms
        ▼
complete_ms/completed_ms  完成
total_ms = complete_ms - submitted_ms
```

页面中的灰色段是排队，蓝/橙/绿段分别是顺序读、随机写和 flush 的设备处理。点击延迟柱或长尾时间线中的任意操作，可下钻到该延迟区间；再点批次 chip/行即可查看**同一 `batch_id` 下的全部操作和四个时间点**。

## 直接查看结果

已经生成了独立静态报告（数据已内联，无需服务端）：

```bash
xdg-open results/index.html     # 或用浏览器直接打开
```

也可以启动静态服务：

```bash
python3 -m http.server 8000 --directory results
# 打开 http://127.0.0.1:8000/
```

## 重新运行

```bash
python3 -m blocklab.cli \
  --device-file .blocklab/block-device.img \
  --out results
```

默认创建并寻址一个 128 MiB 的文件设备，block 为 4 KiB。每个派发的操作都会真实调用：

- 顺序读：`os.pread`
- 随机写：`os.pwrite`
- 主动刷盘：`os.fsync`

同时记录真实系统调用耗时 `host_io_ms`。为了让调度对照可复现，图表使用确定性的**虚拟设备时钟**和透明服务模型；`host_io_ms` 仅证明文件操作已执行，不用主机噪声替代可复现实验。

快速跑测试或生成不含真实文件 IO 的报告：

```bash
python3 -m unittest discover -s tests -v
python3 -m blocklab.cli --no-file-io --out /tmp/blocklab-no-file
```

## 可切换调度器

| ID | 策略 | 倾向 |
|---|---|---|
| `fifo` | 严格按 `(submitted_ms, order)` 派发 | 基线 |
| `deadline` | mq-deadline 风格：flush 3.5 ms、写 12 ms、读 14 ms 截止；未超时时延续 LBA 顺序流 | 平衡 |
| `flush_first` | 有 flush 就先派发最早 flush | 压低 flush 排队尾延迟 |
| `seq_batch` | 宽松截止时间内优先连续顺序读和读写批次，flush 最晚等待约 18 ms | 顺序吞吐/局部性 |

操作一旦开始便不可抢占；高优先级 flush 只能等当前请求结束。flush 插入 barrier 后，顺序流恢复会承担额外局部性惩罚，因此优先级不是“免费”的。

## 两组工作负载

固定随机种子 `26110890`，每个调度器拿到完全相同的操作深拷贝。

1. **`concentrated`：集中刷盘**
   - 10 个批次；
   - 每批 18 个连续顺序读（各 128 KiB）、14 个 4 KiB 随机写；
   - 每批在长队列可能尚未排空时，于约 2 ms 内连续提交 4 个 flush。

2. **`spaced`：间隔刷盘**
   - 12 个批次；
   - 每批 20 个连续顺序读、16 个随机写；
   - 每 52 ms 只有一个 flush，并在顺序流主体之后提交，队列通常较短。

## 当前数据说明了什么

以下为一次确定性报告中的数值；重新生成时虚拟模型结果应保持一致。

### 集中刷盘：调换优先级有明确意义

| 调度器 | Flush p99 | 顺序流批次吞吐中位数 | 最大/平均队列 | Flush 长尾 排队/处理 |
|---|---:|---:|---:|---:|
| FIFO | 44.4 ms | 125 MiB/s | 32 / 12.5 | 35.8 / 5.6 ms |
| Deadline | 28.5 ms | 49 MiB/s | 35 / 19.8 | 20.6 / 5.7 ms |
| Flush-Prio | **24.8 ms** | 54 MiB/s | 36 / 19.6 | **16.9** / 5.7 ms |
| Seq-Batch | 43.7 ms | **155 MiB/s** | 28 / 10.1 | 35.3 / 5.7 ms |

- FIFO / Seq-Batch 的 flush 长尾主要是**长队列等待**，不是 flush 设备处理本身：排队约 35 ms，设备处理约 6 ms。
- 换成 Flush-Prio 后，flush p99 降低约 43%，但顺序流会被 flush barrier 打断；批次吞吐中位数从约 155 降到 54 MiB/s，等待被转移到读/写请求，总队列等待面积也上升。
- 因此，当**集中 flush + 设备接近饱和 + flush SLO 紧张**同时出现时，给 flush/紧急请求更高优先级是有意义的；若目标是顺序带宽，则应允许顺序流攒批并给 flush 设较宽松但有界的截止时间。

### 间隔刷盘：队列不是主要矛盾，不应无条件偏向 flush

| 调度器 | Flush p99 | 顺序流批次吞吐中位数 | 最大/平均队列 | Flush 长尾 排队/处理 |
|---|---:|---:|---:|---:|
| FIFO | 21.1 ms | 125 MiB/s | 24 / 9.0 | 5.7 / 12.5 ms |
| Deadline | 18.3 ms | 116 MiB/s | 24 / 8.7 | 4.9 / 12.5 ms |
| Flush-Prio | **12.8 ms** | 128 MiB/s | 23 / 8.8 | **0.3 / 12.5 ms** |
| Seq-Batch | 16.7 ms | **148 MiB/s** | 24 / 7.9 | 3.2 / 12.5 ms |

- 稀疏 flush 下，最差尾巴由个别 flush 的**设备侧尖峰**占据：处理约 12.5 ms，而 Flush-Prio 已把排队压到约 0.3 ms。
- 这时继续提高 flush 优先级无法消除真正的设备尖峰，只会改变请求重排和局部性；Deadline 或 Seq-Batch 通常更划算。
- 如果业务有非常紧的日志/commit p99 SLO，Flush-Prio 仍能消掉最后几 ms 排队；但如果尖峰来自设备/fsync 本身，下一步应排查磁盘写缓存、journal、GC/限流或批量提交，而不是继续调队列优先级。

## 结果页交互

- 顶部切换**集中/间隔工作负载**和当前详情使用的**调度器**；所有 KPI、时间线和下钻跟随同一状态。
- 四张对照图：flush p95/p99、顺序吞吐、队列深度、设备服务时间构成。
- 延迟分布柱可点击；深色柱为 p90 以上长尾。
- 长尾时间线默认只显示 Top 10%，可关闭开关查看全部操作。
- 点击任意时间线行或批次 chip，右侧显示同批所有操作的提交/派发/设备完/完成时间和相位条。
- 完整指标表提供图表的表格等价视图。

## 代码结构

```text
blocklab/
  workload.py    # 确定性 trace、LBA、块大小和基础服务噪声
  device.py      # 普通文件块设备：pread/pwrite/fsync
  scheduler.py   # FIFO / deadline / flush-first / seq-batch 选择器与局部性惩罚
  simulator.py   # 单设备事件循环、时间戳、指标、批次汇总
  report.py      # 报告 JSON + 内联静态 HTML
  cli.py         # 命令行入口
web/
  template.html  # 结果页骨架
  styles.css     # 明/暗主题与图表、时间线、下钻样式
  app.js         # 无依赖 SVG/HTML 图表和交互
tests/           # 时间顺序、策略、权衡、文件设备和报告测试
results/
  index.html     # 已生成的独立结果页
  report.json    # 完整机器可读数据
```

## 设计边界

这是一个用于调度推理的轻量模型，不是内核 IO 栈或真实磁盘基准：

- 单设备、一次只服务一个操作，使队列效应清晰；
- 服务时间由透明公式和固定随机种子生成，包含顺序局部性、随机写抖动和周期性 flush 尖峰；
- 真实 `fsync` 会执行，但其主机耗时受容器/文件系统影响，因此只作为 `host_io_ms` 附带记录；
- 未建模 NCQ 多深度、io_uring 轮询、多队列硬件并行、文件系统 journal 合并和设备端缓存调度。

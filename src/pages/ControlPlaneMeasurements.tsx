const repo = "https://github.com/vLLM-HUST/vllm-hust-benchmark/blob/";
const pool = repo + "f60e4b15eb8224fbbe26c93bca9faee1dba524d7/reports/instance-controller-scaling-20261120/README.md";
const routing = repo + "e0f197a285a0b30bbcf413ecd6ed302004ef0fdf/reports/kv-controller-routing-20261119/README.md";
const milestone = "https://github.com/vLLM-HUST/vllm-hust-benchmark/blob/85ef2f3cd2d13e558499952b097929b6fa85c504/reports/controller-milestone-20261113/README.md";
const sweSmith = "https://github.com/vLLM-HUST/vllm-hust-benchmark/blob/4feff0ff14b9aff3146ea09bec5081b1047526e8/reports/kv-controller-swe-smith-20261114/README.md";

function Pair({labels, values, max}: {labels: [string,string]; values: [number,number]; max: number}) {
  return <div className="cp-batch-group">{values.map((v,i)=><div className="cp-batch-row" key={labels[i]}>
    <span>{labels[i]}</span><div className="cp-batch-track" aria-hidden="true"><i className={i===0?"baseline":undefined} style={{width:(100*v/max)+"%"}}/></div><b>{v.toFixed(2)}</b>
  </div>)}</div>;
}

export function KvMeasurements() {
  return <aside className="cp-measured"><h4>真机实测 · 把主机 KV 取回后，续轮能提前多久输出？</h4>
    <div className="cp-batch-chart"><strong>同一 8,192-token 输入，第二次请求的首 token 延迟（ms）</strong>
    <Pair labels={["原生引擎","主机 KV 回载"]} values={[370.70,254.37]} max={400}/>
    <small>Ascend 910B2 · Qwen3-0.6B · 每臂一次重复请求，均生成相同的 8 个 token。</small></div>
    <p>从客户端发送到收到首个生成 token，耗时下降 31.38%。引擎日志记录 5 ms 回载 8,192 tokens，外部前缀命中计数增加 8,191。5 ms 是引擎搬运时间，254.37 ms 覆盖完整首 token 路径。这组数据验证了主机 KV 回载；动态逐层重配置的 TPOT 和 TBT 收益仍待配对测量。 <a href={import.meta.env.BASE_URL+"evidence/control-plane/kv-reload.json"}>配对时间戳、输入摘要与回执 ↗</a></p>
    <details><summary>什么时候搬运更贵？跨节点按需拉取的 24 对测量</summary>
      <p>两台 RTX A6000、Qwen2.5-0.5B BF16 TP1，固定目标副本和输入，比较远端 KV 按需读取与目标本地重算。512、2,048、8,192、16,384 tokens 各测 6 对。24/24 次拉取都命中完整前缀，首 token 均慢于重算；8,192 tokens 档中位数为 1,001.5 ms 对 189.5 ms。两端拓扑和模型均与上面的 Ascend 测量不同。24 对中有 1 对输出 token 存在差异。 <a href={import.meta.env.BASE_URL+"evidence/control-plane/kv-fetch-vs-recompute.json"}>四档逐对回执 ↗</a></p>
    </details>
    <p><small>TODO：上面两组回执（kv-reload、kv-fetch-vs-recompute）的原始 run 尚未归档到 benchmark 仓库，暂以站内记录为准；补齐后替换为冻结提交链接。</small></p>
    <details className="cp-fold-spaced"><summary>相关：工具等待期对KV进行提前准备</summary>
      <p>2 × RTX A6000、两个 Qwen2.5-0.5B-Instruct 副本、固定 24-program SWE-smith 回放（每臂 437 次前台调用）：选择性 prewarm 在工具等待时按副本负载与可复用前缀决定是否提前 prefill，73 次探测命中 15 次，12 个获益 prompt 中位多命中 5,856 token、省 76.6 ms prefill；完成时间基本持平（−1.5% ~ −2.1%），整批 P95 降低 3.9% ~ 24.8%（随配置）。TokenCake 把 KV 放进 CPU 池后 prefill token 降 20.4% ~ 23.9%，但完成时间 +8.36% ~ +16.37%（变差）。结论：投机准备能换到尾延迟，换不到整批完成时间，且依赖等待窗口长度与命中率。</p>
      <p><a href={sweSmith}>KV Controller on SWE-smith 报告↗</a></p>
    </details>
    <details className="cp-fold-spaced"><summary>同项目的多实例 KV 感知路由结果</summary><p>两张 RTX A6000，Qwen2.5-0.5B，每个副本固定 512 MiB 设备 KV 和 1 GiB 主机 KV。48 个 SWE-smith program 的三对回放中，只改变副本选择策略，整批中位缩短 14.71%，吞吐中位提高 17.25%；24-program 组整批中位缩短 4.35%。两组衡量的是选址收益。 <a href={routing}>逐对结果与冻结配置 ↗</a></p></details>
  </aside>;
}

export function PoolMeasurements() {
  return <aside className="cp-measured"><h4>真机实测 · 第三个副本赶上了哪个波峰？</h4>
    <div className="cp-batch-chart"><strong>全批请求端到端 P95（秒）</strong>
      <h4>单峰 · 每臂 6,870 条</h4><Pair labels={["固定 2","动态 1–3"]} values={[449.89,344.56]} max={500}/>
      <h4>双峰 · 每臂 10,050 条</h4><Pair labels={["固定 2","动态 1–4"]} values={[398.55,399.78]} max={500}/>
      <small>4 × RTX A6000 · Qwen2.5-7B-Instruct · Azure Code 同轨迹顺序配对 · 包含窗外完成的请求。</small></div>
    <p>单峰中，第三个副本在 674.8 s 启动，957.8 s 首次接单，间隔 283.0 s，赶上了 840–1,020 s 的高峰。全批 P95 降低 23.4%。双峰中，第三个副本在两峰之间首次接单，两次高峰均只有两个副本承接流量，全批 P95 上升 0.3%。</p>
    <p>单峰、双峰动态组的窗口内平均模型预约分别为 2.085 和 2.060 个副本，都超过预设上限 2，因此两次均未通过延迟与预约的联合门槛。两臂的平台资源均为四张卡，配对失败和缺失均为零。 <a href={pool}>查看峰内接单、资源账与配对报告 ↗</a></p>
    <details><summary>提前扩容能否降低峰段首 token 延迟？</summary>
      <p>Azure Code 已知到达时刻回放，比较历史固定 2 副本与计划扩缩 1–4 副本。目标峰段（930–960 s）两组都完成 334 条请求，达标请求（首 token ≤ 2 s 且每输出 token ≤ 100 ms）从 58 条增至 191 条，首 token 时延 P95 从 4.7635 s 降至 1.2563 s；动态组在第 800.78 s 提交三个作业，第 894.48 s 首次观测到四副本就绪，第 3、4 副本在峰段分别处理 89、78 条请求。</p>
      <p>但全窗口（1,320 s，两组各 4,132 条）达标请求从 1,649 条降到 1,213 条，未通过收益门槛。 <a href={milestone}>原始 milestone 回执与逐段统计 ↗</a></p>
    </details>
  </aside>;
}

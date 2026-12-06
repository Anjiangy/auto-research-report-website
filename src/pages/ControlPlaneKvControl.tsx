import { Link } from "react-router-dom";
import "./control-plane-kv-control.css";

const BENCHMARK =
  "https://github.com/vLLM-HUST/llm-workloads-and-benchmarks/tree/ac1d5ed516112c019c1acb63481154aabb90409c/reports/";

/** 上下文随步数增长：示意曲线，用来解释“单调增长”这件事。 */
function ContextGrowthFigure() {
  const points = Array.from({ length: 33 }, (_, i) => {
    const tokens = Math.min(24576, 1400 + i * 760);
    return [24 + i * 14, 190 - (tokens / 24576) * 150] as const;
  });
  const line = points.map(([x, y]) => `${x},${y}`).join(" ");
  const capY = 190 - (20480 / 24576) * 150;
  return (
    <figure className="kv-figure plain">
      <svg viewBox="0 0 500 220" role="img" aria-label="program 上下文随步数单调增长的示意曲线">
        <line x1="24" y1="190" x2="472" y2="190" stroke="#cbd8d1" />
        <line x1="24" y1="40" x2="24" y2="190" stroke="#cbd8d1" />
        <line x1="24" y1={capY} x2="472" y2={capY} stroke="#e3b7a8" strokeDasharray="5 4" />
        <text x="30" y={capY - 6} fontSize="10" fill="#a9695a">容量上限</text>
        <polyline points={line} fill="none" stroke="#2f7d5a" strokeWidth="2.4" />
        <text x="24" y="208" fontSize="10" fill="#7a8a82">步数 →</text>
        <text x="30" y="30" fontSize="10" fill="#7a8a82">上下文 token</text>
      </svg>
      <figcaption>
        示意：Agent 在 reasoning / acting 之间来回切换，prompt 长度随步数单调增长。
        只靠“满了再驱逐”等于把最贵的前缀交给引擎的 LRU 随机决定。
      </figcaption>
    </figure>
  );
}

/** 三条代表性 program 的生命流：reasoning 与 acting 交替，窗口长度差异极大。 */
function LifelinesFigure() {
  const rows = [
    { name: "A · 短命令", segs: [[0, 26, "r"], [26, 30, "a"], [30, 52, "r"], [52, 57, "a"], [57, 78, "r"], [78, 81, "a"], [81, 104, "r"], [104, 108, "a"], [108, 120, "r"]] },
    { name: "B · 长编译", segs: [[0, 18, "r"], [18, 44, "a"], [44, 62, "r"], [62, 96, "a"], [96, 120, "r"]] },
    { name: "C · 中途暂停", segs: [[0, 30, "r"], [30, 54, "a"], [54, 70, "r"], [70, 74, "a"], [74, 120, "r"]] },
  ] as const;
  const x = (t: number) => 76 + (t / 120) * 386;
  return (
    <figure className="kv-figure">
      <svg viewBox="0 0 500 190" role="img" aria-label="三条 program 生命流中 reasoning 与 acting 窗口的对比">
        {rows.map((row, i) => {
          const y = 34 + i * 46;
          return (
            <g key={row.name}>
              <text x="8" y={y + 12} fontSize="10.5" fill="#4d5d55">{row.name}</text>
              {row.segs.map(([from, to, kind], j) => (
                <rect
                  key={j}
                  x={x(from)}
                  y={y}
                  width={Math.max(1, x(to) - x(from))}
                  height="18"
                  rx="3"
                  fill={kind === "a" ? "#7cc4a2" : "#dbe7e0"}
                />
              ))}
            </g>
          );
        })}
        <text x="76" y="172" fontSize="10" fill="#7a8a82">0s</text>
        <text x="440" y="172" fontSize="10" fill="#7a8a82">120s</text>
      </svg>
      <div className="kv-legend">
        <span><i className="kv-dot" style={{ background: "#dbe7e0" }} /> reasoning（产出 token，KV 一直在用）</span>
        <span><i className="kv-dot" style={{ background: "#7cc4a2" }} /> acting（工具执行，KV 占容量但不产出）</span>
      </div>
      <figcaption>
        示意（形态取自 mini-swe-bench 轨迹）：同为激活态的 program，acting 窗口可以从几秒到几十秒。
        “等窗口”不是全局假设，而是逐 program 的判据——窗口够长才值得动手。
      </figcaption>
    </figure>
  );
}

/** 四类动作在四个长度档上的代价倍数（相对“完全重算”）。 */
function CostRatioFigure() {
  const groups = [
    { label: "~4.8k", values: [1, 5.0, 7.9, 16.2] },
    { label: "~10.6k", values: [1, 3.0, 7.9, 14.8] },
    { label: "~22.4k", values: [1, 2.2, 7.2, 7.3] },
    { label: "~24k", values: [1, 2.07, 6.8, 11.3] },
  ];
  const colors = ["#c9d8d0", "#2f7d5a", "#3b6fd4", "#b0894f"];
  const max = 16.2;
  return (
    <figure className="kv-figure">
      <svg viewBox="0 0 520 210" role="img" aria-label="不同上下文长度下各 KV 控制动作相对重算的耗时倍数">
        {groups.map((group, gi) => {
          const baseY = 28 + gi * 44;
          return (
            <g key={group.label}>
              <text x="8" y={baseY + 22} fontSize="10" fill="#4d5d55">{group.label}</text>
              {group.values.map((value, vi) => {
                const width = (value / max) * 330;
                return (
                  <g key={vi}>
                    <rect x="56" y={baseY + vi * 8} width={width} height="6" rx="3" fill={colors[vi]} opacity={vi === 0 ? 0.55 : 0.9} />
                    <text x={62 + width} y={baseY + vi * 8 + 5} fontSize="8" fill="#6c7d74">
                      {vi === 0 ? "1×" : `${value}×`}
                    </text>
                  </g>
                );
              })}
            </g>
          );
        })}
        <text x="8" y="200" fontSize="10" fill="#7a8a82">相对“完全重算”的耗时倍数（越小越好）</text>
      </svg>
      <div className="kv-legend">
        <span><i className="kv-dot" style={{ background: colors[0] }} /> 完全重算</span>
        <span><i className="kv-dot" style={{ background: colors[1] }} /> 同卡 offload + restore</span>
        <span><i className="kv-dot" style={{ background: colors[2] }} /> 卡间 P2P 直搬</span>
        <span><i className="kv-dot" style={{ background: colors[3] }} /> 经 host 池中转</span>
      </div>
      <figcaption>
        关键路径上的代价：所有主动动作都比重新 prefill 贵。这条结论在 32k 以内都没有反转，
        所以“搬”只可能靠 acting 窗口把成本藏起来，而不能指望它比算便宜。
      </figcaption>
    </figure>
  );
}

const actions = [
  { name: "Retain", desc: "KV 留在原卡，后续直接复用。", cost: "持续占显存", gain: "恢复零成本" },
  { name: "Drop", desc: "释放 KV，下一轮重新 prefill。", cost: "GPU 算力 + 时间", gain: "立刻腾出显存" },
  { name: "Offload", desc: "KV 搬到 Host RAM，需要时再搬回。", cost: "Host 内存 + 搬运带宽", gain: "腾显存且免重算" },
  { name: "Migration", desc: "KV 换一张卡，换执行位置。", cost: "卡间带宽 + 目标显存", gain: "源卡释放，位置可变" },
];

const costRows = [
  ["~4.8k", "0.636", "3.16（5.0×）", "5.00（7.9×）", "10.35（16.2×）"],
  ["~10.6k", "1.596", "4.79（3.0×）", "12.55（7.9×）", "23.7（14.8×）"],
  ["~22.4k", "4.133", "9.17（2.2×）", "29.8（7.2×）", "30.4（7.3×）"],
  ["~24.0k", "4.58", "9.47（2.07×）", "37.8（6.8×）", "62.6（11.3×）"],
];

export default function ControlPlaneKvControl() {
  return (
    <div className="cp-kvc">
      <p>
        上一节先固定了执行位置，讨论每一层 KV 放在设备还是主机；这一节换一个粒度：
        program。同一个 program 的上下文只增不减，而它什么时候回来、值不值得留，是可以预测的。
      </p>

      <section>
        <h3>有什么问题？上下文只增不减，被动驱逐等于重算</h3>
        <p>
          Agent 在 reasoning 与 acting 之间反复切换，prompt 长度单调增长。显存不够时，控制面只能暂停
          优先级更低的 program——被暂停的 KV 通常交给引擎的 LRU 被动驱逐，等 program 回来再整段重算。
          这个默认路径忽略了一件事：<strong>KV 值不值得留，是一个关于“它什么时候回来”的问题</strong>。
        </p>
        <ContextGrowthFigure />
      </section>

      <section>
        <h3>为什么重要？窗口是 program 自己的，不是全局的</h3>
        <p>
          被暂停或正在等工具的 program 完全不产生新 token，但它的 KV 仍占着容量。
          同样占用几 GB 显存，有的 program 几秒后就回来，有的要等几十秒，还有的再也不会回来。
          窗口长度决定这段时间能藏下多少搬运成本，也决定“搬”是否值得。
        </p>
        <LifelinesFigure />
        <div className="kv-callout">
          判据不是“要不要 offload”，而是 <strong>P(回来) × 省下的重算成本</strong> 是否大于
          <strong> 搬运 + 预留 + 干扰</strong>。窗口长、上下文长、回来概率高的 program 才值得动手；
          其余情况，保留或直接丢弃反而更优。
        </div>
      </section>

      <section>
        <h3>我们怎么做？四种动作，四种账</h3>
        <div className="kv-grid-4">
          {actions.map((action) => (
            <article className="kv-card" key={action.name}>
              <h3>{action.name}</h3>
              <p>{action.desc}</p>
              <p className="kv-meta">代价：{action.cost}<br />收益：{action.gain}</p>
            </article>
          ))}
        </div>
      </section>

      <details>
        <summary>代价实测：关键路径上，主动操作都比重新计算贵</summary>
        <p>
          单卡 32k 上下文内，用真实请求测了四档长度：完全重算、同卡 offload、卡间直搬、经 host 池中转。
          单位是秒；括号内是相对重算的倍数。
        </p>
        <div className="kv-table-wrap">
          <table>
            <thead>
              <tr>
                <th>实测 token</th>
                <th>完全重算</th>
                <th>同卡 offload + restore</th>
                <th>卡间 P2P 直搬</th>
                <th>经 host 池中转</th>
              </tr>
            </thead>
            <tbody>
              {costRows.map((row) => (
                <tr key={row[0]}>
                  <td className="kv-num">{row[0]}</td>
                  <td className="kv-num">{row[1]}</td>
                  <td className="kv-num">{row[2]}</td>
                  <td className="kv-num">{row[3]}</td>
                  <td className="kv-num">{row[4]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="kv-note">
          口径：单次请求端到端；卡间与 host 中转包含序列化、传输与目标侧 restore。
        </p>
        <CostRatioFigure />
        <ul>
          <li>同卡 offload 的比值随长度收窄但不反转：4.8k 是 5.0×，24k 降到 2.07×，到 32k 仍未跌破 1。</li>
          <li>卡间搬运更贵：P2P 6.8–7.9×，host 中转 7.3–16.2×；export 是主导项（28k 时占端到端约 58%）。</li>
          <li>所以收益只能来自“藏”：把搬运放进 acting 窗口，窗口内成本接近 0；窗口外的每一次搬都是亏的。</li>
        </ul>
      </details>

      <details>
        <summary>控制策略：O(1) 计数 + 生存预测，把动作分成四类</summary>
        <p>
          不依赖离线数据集、不阻塞主路径：用网关注入的 program_id，在请求主路径上以 O(1) 更新
          每个 program 的上下文长度、轮次、acting 间隔、是否以工具调用收尾；再用在线生存模型
          预测“会不会回来、还要等多久”，据此把每个 program 归入 MOVE、HIDE、KEEP、DROP 四类。
        </p>
        <p>
          MOVE = 搬到更合适的位置；HIDE = 借 acting 窗口把搬运藏起来；KEEP = 原位保留；
          DROP = 直接释放、下次重算。
        </p>
        <div className="kv-table-wrap">
          <table>
            <thead>
              <tr>
                <th>条件</th>
                <th>判断</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>窗口 ≫ 搬运耗时</td><td>HIDE：藏进 acting 窗口，收益来自“回来免重算”</td></tr>
              <tr><td>窗口短、回来概率高</td><td>KEEP：不动，省下搬运与干扰</td></tr>
              <tr><td>上下文长、回来概率低</td><td>DROP：释放容量给更可能复用的 program</td></tr>
              <tr><td>目标卡有余量且位置更优</td><td>MOVE：只有目标侧预留可得时才搬，否则退化为排队</td></tr>
            </tbody>
          </table>
        </div>
        <p className="kv-note">
          注意：窗口收益依赖负载形态。在我们采集的 742 条 program 轨迹上，工具执行时长中位约 5 s（占比约 1%），
          只有 pytest、编译、依赖安装这类长命令才显著。所以策略必须逐 program 选择，不能全局默认开启。
        </p>
        <p>
          证据：kv-controller 的三策略实测记录、program 特性统计、窗口可行性分析；
          同源 benchmark 发布见 <a href={BENCHMARK} target="_blank" rel="noreferrer">llm-workloads-and-benchmarks / reports ↗</a>，
          实验记录与逐项数据见<Link to="/topics/distributed-inference-control-plane?view=evidence">实测与工程证据</Link>。
        </p>
      </details>
    </div>
  );
}

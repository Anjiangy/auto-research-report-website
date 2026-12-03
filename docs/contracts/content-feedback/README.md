# 内容反馈交接与实现顺序

本分支以 `KazzeMaru/auto-research-report-website@63abe543` 为基线。[团队 PR #7](https://github.com/KazzeMaru/auto-research-report-website/pull/7) 包含公开反馈的工作台界面、本人和审核 API、SQLite 存储及测试。核查结果已在 [issue #6](https://github.com/KazzeMaru/auto-research-report-website/issues/6#issuecomment-7377695375) 交接。周期批次、生成侧候选评测和实际发布属于后续交付。

[反馈开发计划与进展](PLAN.md) 记录需求、审查发现、测试与团队交付流程。

## 工作台联调

反馈 router 与公共原文核验器通过工作台 schema v4 的启动路径挂载。后端复用同一份版本化网页数据或 live 报告清单。测试域必须有可匹配的固定版本报告文件。工作台用 Node 22 构建，浏览器和 API 同源，公开 Pages 仅预览。

审核名单由网站运维在私有配置中设置 `WORKBENCH_FEEDBACK_REVIEWER_IDS`，值为逗号分隔的**工作台内部 user_id**，修改后重新启动网站进程。默认名单为空。GitHub 名称只用于仓库协作，不能直接作为工作台授权标识。普通成员通过账号菜单的“我的反馈”打开列表，已指定的可写成员还能切换到“反馈审核”。筛选日期按 UTC 自然日计算，起止日均包含在内。

备份时需同时覆盖 `quality-feedback/feedback.sqlite3` 和数据目录中的 `.quality-feedback-initialized`。已有标记但库丢失时，服务拒绝自动创建空库。历史备份恢复还须核对备份后的删除事实；上线前需由运维验证恢复演练。当前实现清除的是在线质量库的记录，备份保留策略由部署方管理。

可在 Linux 工作台开发环境按公共选文契约中的命令安装依赖。针对本改动，可运行 `python -m pytest -c server/pyproject.toml server/tests/test_content_feedback.py` 和 `npx vitest run src/pages/content-feedback.test.tsx src/pages/public-content-source.test.tsx`。普通前端构建与正式工作台发布是两个步骤；正式生成工作台发布包时，[已有构建器](../../../scripts/build-workbench.mjs) 会校验 Git origin 与干净源码，团队 fork 的 PR 合并之后还需按原站发布流程部署。

## 代码复用核查

| 能力 | 代码或任务依据 | 反馈组交付 |
| --- | --- | --- |
| 登录、准入、身份、同源和 CSRF | [auth/service.py](../../../server/src/research_workbench/auth/service.py)，`require_member` 在写请求上检查 Origin 和 CSRF | 从会话取得内部 user_id。普通查询限定本人，跨用户的审核查询另行授权。viewer 保持只读。 |
| 公共选文、可信来源 | [交接契约](../public-content-selection/README.md)、[选文面板](../../../src/pages/PublicContentSelection.tsx)、[resolver](../../../server/src/research_workbench/public_content_source.py) | 在面板接入单个操作。沿用 fixed target 和 highlightText，写入服务调用同一 resolver。它校验版本和 SHA-256 并返回选中原文、坐标和 artifact 哈希。它当前不返回整段文本。 |
| 私人研究报告 | [Notes 服务](../../../server/src/research_workbench/agent_notes/service.py)、[笔记任务](https://github.com/KazzeMaru/auto-research-report-website/issues/5) | 私人报告仅保存到本人 Notes，交由笔记组接入。反馈接口只接受公开 daily/topic 目标。 |
| 数据、事务 | [工作台目录](../../../server/src/research_workbench/config.py)、[控制库门禁](../../../server/src/research_workbench/archive_contract.py)、[Notes 幂等与删除](../../../server/src/research_workbench/agent_notes/service.py) | 复用 SQLite、私有目录和事务实践。独立质量库保存当前态、快照、修订、人工审核决定和创建回执。批次事件属于后续增量。 |
| 请求接入 | [网站组装](../../../server/src/research_workbench/app.py)、[请求体限制](../../../server/src/research_workbench/security.py)、[现有前端请求](../../../src/pages/workbench-agent-api.ts) | 在同源工作台挂载自己的 router 和受限客户端。共用登录会话、取消请求和账号切换清理，为具体写路由设字节上限。选文上限按 Unicode 码点，网络请求上限按 UTF-8 字节，中文和 emoji 都要验收。 |
| 统计和审核 | [已有管理员指标](../../../server/src/research_workbench/agent_storage/control_schema.py)、[历史报告修订](../../../scripts/review-report-entries.py) | 现有指标计量 Agent 的执行和用量。新增反馈队列和统计查询；已审核历史日报的修订沿用网站已有的版本发布机制。 |
| 生成侧对接 | [生成端基线 10246f53](https://github.com/intellistream/auto-research-report/tree/10246f53)、[批次、候选、评测与发布契约](https://github.com/intellistream/auto-research-report/blob/10246f53/src/sage_vllm_daily/contracts/improvement.py)、[网站依赖锁](../../../engine/src/research_execution/producer-lock.json) | 周期任务消费有效反馈 revision，导出已审核案例。生成仓库 main 的 improvement.py 与网站 producer-lock 所列文件 SHA-256 相同。生成端已有报告复核和评测样例，FeedbackBatch 是离线数据模型。 |
| AI 与跨组查询 | [整体任务](https://github.com/intellistream/auto-research-report-website/issues/135) | 给 AI 组提供仅本人的查询、计数、状态及原文链接。通用助手和工具注册由 AI 组负责。 |

## 已确认的产品规则

- “有帮助”可直接提交。原因可选“讲解清楚”“证据充分”。“存在问题”必须从“事实错误”“缺少条件”“引用不符”“难以理解”“其他”中选择一项。选择“其他”时，去掉首尾空白后的说明必须非空。
- 审核权限来自显式指定的工作台账号。使用稳定的内部 user_id 授权，不按昵称匹配，也不把管理员、维护者整体授权。审核人员能看其他用户明确提交的公共反馈；审核内部意见与普通用户看到的结果分别投影。
- 撤回保留本人历史并从有效统计和所有后续处理排除。删除清除本条反馈的原文副本和说明，包括历次修订和派生材料中的副本。仅保留防重放所需的不含正文的标记。原公开报告本身不受影响。
- 用户提交后可查看本条意见的评估进度、历史内容修订进度和未来生成改进进度。每种进度绑定独立的真实记录。

## 当前存储与 API

运行时使用 `WORKBENCH_DATA_DIR/quality-feedback/feedback.sqlite3`。数据库由网站后端初始化，目录和快照置于私有数据目录。Git 交付建库、版本检查、查询代码和测试。短选文在数据库事务中保存。第二阶段计划按批次将导出和评测材料放入独立 artifacts 子目录。先保存批次关系与版本，再以临时文件和原子改名发布完整产物。恢复时以有效性标记校验产物，旧备份、已删除明细和未完成导出均不得重新发布。

| 同源入口 | 行为 |
| --- | --- |
| POST /api/feedback/v1/items | 登录成员提交 target、highlightText、评价、原因及说明。幂等键限定账号和操作。返回 id 与创建 revision；详情提供当前状态。 |
| GET /api/feedback/v1/items 与 GET /api/feedback/v1/items/{id} | 查询本人的列表或详情。支持有界分页、来源、时间、评价和状态筛选。返回可重放的固定版本定位及对外状态。 |
| PATCH /api/feedback/v1/items/{id} | 携带 expectedRevision 修改评价、原因和说明。原文目标不可切换。 |
| POST /api/feedback/v1/items/{id}/withdraw 与 DELETE /api/feedback/v1/items/{id} | 对指定 revision 撤回或删除。清除材料不依赖源站仍能读取该报告。 |
| GET /api/feedback/v1/review/items 与 GET /api/feedback/v1/review/items/{id} | 经显式授权的审核人员分页读取有效公共反馈及审核资料。 |
| GET /api/feedback/v1/review/stats | 在相同筛选和有效性口径下汇总。按反馈 ID 计条数，修改不重复计数。归并后的问题数待第二阶段引入问题实体后统计。 |
| POST /api/feedback/v1/review/items/{id}/decisions | 记录审核人、时间、所针对的 revision、对外结论和可选内部备注。已撤回、已删除或版本过期的材料拒绝写入。 |

所有写请求以现有会话取得身份，并按同源和 CSRF 规则验证。外部输入不得指定 owner、审核权限或发布状态。建议使用 401 表示未登录，403 表示角色或同源校验失败，404 隐藏他人记录或表示固定版本不可用，409 表示旧版本或幂等键冲突，413 表示请求超限，422 表示选区、原文或评价输入不合法。来源存储暂时不可用要与确定失效区分；现有 resolver 将部分读取错误统一映射为 source_unavailable，联调时需核对。

## 一致性与验收顺序

1. 先验证读者提交路径。固定来源版本和选区由后端核验。当前态、首版修订、可信快照与幂等回执在一个事务中提交，提交成功后返回回执。重复同键同内容返回同一结果，同键异内容返回冲突。两个标签页同时改同一 revision，只允许一个成功。
2. 接入本人管理与审核台。本人页和审核页从同一数据库读取。审核记录绑定确切的反馈修订，修改后须重新评估。服务端按角色投影字段，普通用户读不到内部备注。测试两位成员、viewer、指定审核员、未指定的管理员、登录过期及切换账号时的在途请求。
3. 以数据库的活动反馈作为共同统计来源。请求失败后重试、列表刷新、管理员审阅、撤回和删除后，数量与明细保持一致。审核与删除竞态不能恢复已删除正文。旧幂等回执不能回放已删除内容。
4. 接入定期分析。冻结有效 feedbackId 与 revision，归类去重、对照证据、辅助核查、人工复核、生成候选并独立评测。证据不足留待人工。批次冻结后仍在分析和发布前重验材料、权限和基线，阻止撤回、删除和过期修订继续使用。对衍生工件实现失效和清理，包括导出与删除竞态。
5. 交付发布门禁。要求 holdout 独立评测、passed_thresholds=true、版本和实际 producer-lock 匹配、材料仍有效、人工批准、具备回滚点。示例失败案例必须被拦下。实际采用或发布以相应系统的回执为准。若候选需要修改生成程序，先告知负责人，再另行安排生成仓库的 PR。
6. 提供两账号真实工作台联调、浏览器回放、前后端回归记录和限制。Pages 可演示选文并提示前往工作台；只有真实工作台的持久化、权限、撤回及发布阻断验证通过才能验收。分阶段提交，第一阶段只引入其需要的数据结构。

原始任务见 [fork #6](https://github.com/KazzeMaru/auto-research-report-website/issues/6)。

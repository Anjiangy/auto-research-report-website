# 公开内容反馈开发计划与进展

维护人：WMASTER123。更新日期：2026-12-03。审查的功能版本为 `3d2b752`。本页用于决定下一步做什么、谁接手、什么结果算完成。部署参数与原文定位规则分别见[联调说明](README.md)和[公共选文契约](../public-content-selection/README.md)。

## 仓库与一次性交付方式

| 仓库 | 基线与职责 |
| --- | --- |
| [WMASTER123 的独立反馈仓库](https://github.com/WMASTER123/auto-research-report-website-feedback) | 个人开发与审查入口。以 `main` 保存可交接进展。该库从 KazzeMaru 的网站基线建立，完整保留首版六个提交、测试和说明。后续小提交先在这里整理。 |
| [KazzeMaru 的团队网站仓库](https://github.com/KazzeMaru/auto-research-report-website) | 本地新克隆的来源，基线 `63abe543`，含选文前置。先前[团队草稿 PR #7](https://github.com/KazzeMaru/auto-research-report-website/pull/7) 停在 `3d2b752`；个人新库的提交不会自动更新该草稿。 |
| [WMASTER123 原有的网站 fork](https://github.com/WMASTER123/auto-research-report-website) | 原开发分支保留首版六个提交。该库的 main 有 3 个独有的 KV 复用专题提交；新库以团队版本为父线，只承接反馈分支的后续提交。 |
| [intellistream 生成仓库](https://github.com/intellistream/auto-research-report) | 已读 `10246f53` 的批次、候选、评测和发布契约。只有改进候选确实要改生成代码或依赖锁时，才向负责人单独说明并安排该仓库的 PR。 |

交付时从最新 `KazzeMaru/main` 核对选文与 API 契约，在兼容的 GitHub fork 分支上一次性整理新库的反馈增量并更新团队草稿。对照最终差异、权限测试和验收记录后再申请合入。个人新库是独立仓库，不能直接把它当作团队 GitHub fork 网络中的 PR 来源。核查记录见 [issue #6](https://github.com/KazzeMaru/auto-research-report-website/issues/6#issuecomment-7377695375)。

## 用户需求与职责

| 使用者 | 最终应能完成的操作 | 当前进展与责任 |
| --- | --- | --- |
| 读者 | 在公开日报或固定版本专题的已标记正文选中一段，预览原句，提交评价并得到回执。正向原因可选；负向必选“事实错误、缺少条件、引用不符、难以理解、其他”之一，选“其他”须说明 | 反馈组已接入选文面板和可信原文核验，服务端校验与前端表单已有测试 |
| 提交人 | 查询、筛选、分页、跳回原文、修改、撤回、删除自己的反馈。看得到用户可见结论 | 已实现。撤回保留本人历史并退出有效队列；删除清除在线质量库内本条原文副本、历次说明和审核意见，保留防重放标记 |
| 指定审核员 | 跨用户读取明确提交的公共反馈，筛选、统计、写内部说明和对外结论。评估意见、修订旧文、改进未来生成分别展示 | 队列、按条统计和人工评估已实现。后两种结果待接真实修订和发布回执，当前字段为空 |
| 笔记组、AI 助手组 | 私人报告上的评价仅走本人 Notes，并明确告知去向。通用助手如需查“我的反馈”，只读取当前用户授权的记录与计数 | 笔记组负责私人入口，AI 组负责工具注册与回答。反馈组交付只读查询语义、真实状态和原文引用；跨组联调待验收 |
| 质量维护人员 | 定期冻结有效修订、归类去重、核查证据、人工复核、形成改进候选；独立评测、批准、发布并可回滚 | 第二阶段待实现。将单篇错误、表达偏好和生成流程共性问题分开处理，保留每条反馈到候选和发布的对应关系 |

普通成员只能读取本人反馈。写入需工作台会话、精确 Origin、CSRF 和可写角色；viewer 只读。审核还需内部 user_id 出现在 `WORKBENCH_FEEDBACK_REVIEWER_IDS`，默认空名单。管理员身份本身不授予审核权限。审核接口和导出材料都应维持这个数据边界。总需求见 [fork #6](https://github.com/KazzeMaru/auto-research-report-website/issues/6) 和[上游分工 #135](https://github.com/intellistream/auto-research-report-website/issues/135)。

## 前后端接口交接

前端入口为工作台账号菜单及公开选文操作区。API 由网站 Python 后端在工作台 schema v4 下挂载，统一前缀 `/api/feedback/v1`。生产浏览器同源访问。Pages 只验收已开放的静态交互。前端沿用 WorkbenchApi 的会话、CSRF、请求取消和固定路径校验。服务端从会话推导 owner。

| 方法及相对路径 | 请求和成功回执 | 联调要点 |
| --- | --- | --- |
| GET `/access` | 返回 `canReview` | 按返回值显示审核入口；实际授权在每个审核端点再次执行 |
| POST `/items` | `Idempotency-Key` 请求头；JSON 含 `target.dailyReportId`、`target.anchor`、`highlightText`、`rating`、可选 `reason` 和 `note`。201 返回 `{id, revision: 1}` | 从选文回调取得固定版本坐标，按 Unicode 码点核验服务端原文。回执给出创建版本，当前状态从详情读取 |
| GET `/items`、GET `/items/{id}` | 列表返回 `{total,items}`。详情返回可信 `snapshot`、评价、反馈版本、生命周期、评估和对外结论 | 列表摘要与详情各有字段集合。跳转用 `publicSelectionPath(snapshot.target)`。固定版本不可用时仍应保留已存记录的管理入口 |
| PATCH `/items/{id}` | `expectedRevision` 加新的评价、原因、说明，返回新修订号与状态 | 原文目标固定；编辑时再次校验可信快照。版本冲突提示刷新，保留用户尚未提交的输入 |
| POST `/items/{id}/withdraw`、DELETE `/items/{id}?expectedRevision=N` | 撤回的预期修订号在 JSON 正文中；删除的在查询参数中。删除成功为 204 | 两个操作分别确认；来源文件失效时仍可执行。过期 revision 返回 409 |
| GET `/review/items`、GET `/review/items/{id}`、GET `/review/stats` | 队列只含有效记录，审核详情另含内部字段。统计返回 `total` 和按 `source/rating/reason/status` 分组的数量 | 队列与统计共用筛选语义。普通用户响应不得包含内部备注 |
| POST `/review/items/{id}/decisions` | `expectedRevision`、`expectedDecisionVersion`、`status`、`result`、可选 `internalNote` | 区分审核结论版本与反馈修订号。结论包括待补证、已采纳、未采纳；旧审核版本应拒绝覆盖 |

评价枚举为 `helpful/problem`。正向原因为 `clear/well_supported`，负向为 `factual_error/missing_condition/citation_mismatch/hard_to_follow/other`。说明上限 4000 字符，原文摘录上限 20000 字符；请求体另按字节限制。列表支持 `source,rating,reason,status,since,through,limit,offset`，页长默认 25、上限 100。日期按提交时间的 UTC 自然日筛选，首末日均包含。处理 401 登录失效、403 无权限、404 不可见或来源不可用、409 版本或幂等冲突、410 已删除创建请求重放、413 超限、422 输入或原文不符，以及网络异常。服务端代码为现行字段的依据。[API](../../../server/src/research_workbench/feedback_api.py) · [前端客户端](../../../src/pages/workbench-api.ts)

## 统计、同步与存储

- 独立 SQLite 位于 `WORKBENCH_DATA_DIR/quality-feedback/feedback.sqlite3`。现有四表分别是 `feedback`（当前态和快照）、`versions`（每次修订的评价）、`decisions`（按修订记录的审核结论）、`creation_receipts`（创建幂等回执）。数据库运行在工作台私有目录。个人、审核两端均读取这一份数据。
- 创建在一个事务中写入当前态、首版评价及回执。网络超时后以同键、同内容重试。同一账号同键异内容报冲突。更新使用预期 revision，编辑后旧审核结论仍绑定旧 revision。撤回或删除会让原批次引用失效。在线删除事务清除关联内容并使旧创建请求无法恢复该条。
- 审核统计以活动反馈 ID 为单位，修订次数、点击次数和幂等重试均不增加条数。本人历史包含撤回项。第二阶段另存归并后的问题 ID，例如三个人反馈同一句话的同一错误，应能同时说明“3 条反馈、1 个问题”。
- 批次应冻结 `(feedbackId, revision)` 并保留证据来源。分析开始和批准发布前均复核材料有效性、来源版本和生成基线。批次任务和发布回执采用可重试的稳定标识。过期、删除或撤回材料不得被旧任务重新写回。派生工件的清理、旧备份恢复及回滚演练列入后续验收。[存储实现](../../../server/src/research_workbench/feedback_store.py)

## 本轮审查发现

| 优先级 | 发现与证据 | 修复方向及通过标准 |
| --- | --- | --- |
| 发布前 | 完整的旧质量库及初始化标记可以重新打开。临时库实验中，备份后删除记录，再打开旧备份，原 revision 又被识别为有效。初始化标记只覆盖“已初始化但库丢失” | 和运维确定删除事实、备份保留和恢复点的管理。恢复到隔离目录，先重放较新的撤回与删除，再允许查询、导出或审核；以删除前备份演练，结果须读不到被删正文且旧请求不能恢复记录 |
| 联调前 | 审核页依次请求列表和统计。两次读之间撤回时，临时库实验得到列表总数 1、统计总数 0，每次读取单独成立，组合展示不一致 | 将同屏所需的队列与汇总放入同一个读事务返回，或用共同快照版本检测后统一重取。用并发撤回和新提交验收明细与汇总 |
| 联调前 | TypeScript 列表 `Row` 继承含 `note` 的评价类型，但列表 SQL 只返回摘要；详情类型又继承 `Row.source`，实际来源在 `snapshot.target` 中。现有界面碰巧没有读取这两个缺失字段 | 区分摘要、本人详情、审核详情三类 DTO，给真实 API 响应增加契约测试，让界面及跨组调用只依赖真实字段 |
| 浏览器验收前 | 幂等键由选文组件挂载时生成。同一挂载内重试可复用；请求写入成功但回执丢失、用户刷新或重开面板后会生成新键 | 明确“继续上次提交”和“再次评价”两种操作。用服务端回执查询或无正文的短期 pending 标识恢复不确定结果，同时验证账号切换后互不串用 |

前两项使用了独立临时 SQLite，未读取业务数据库。数据类型及组件生命周期为源码审查结论。上述改进均纳入下一轮个人集成，进入团队交付前回填修复提交及复测结果。[审核页](../../../src/pages/ContentFeedback.tsx) · [反馈表单](../../../src/pages/SelectionFeedback.tsx)

## 页面设计与代码规范

沿用 SiteLayout、账号菜单、公开选文侧栏和工作台表单样式。宽屏侧栏使用正文外留白，窄屏保留“选文”开合入口。在同一选文面板内接入反馈操作，避免笔记入口与助手浮层抢焦点。颜色、边框、文字、按钮状态优先使用已有主题变量和工作台样式；当前有反馈专用样式，仍需检查深浅主题、长中文、长来源 ID 和小屏显示。[工作台样式](../../../src/pages/workbench.css) · [选文样式](../../../src/pages/public-content-selection.css)

按“选文提交、本人管理、审核与统计”分清组件职责，给 API 定义清晰的请求和响应类型。公共来源解析、会话授权和统计条件各保留一处权威实现。数据库写入使用短事务、参数化 SQL 和版本检查。变更表结构要说明旧库迁移、失败回退和复测方法。日志与报错避免记录反馈正文、凭据或内部备注。Python 通过 Ruff 与 pytest，TypeScript 通过类型检查、Vitest 和工作台模式构建。提交按问题或完整功能组织，关联需求、测试结果和已知限制。

## 实施顺序与验收

| 顺序与状态 | 主责 / 协作 | 完成条件 |
| --- | --- | --- |
| 1. 已有首版 | 反馈组 | 已完成选文提交、本人操作与指定账号审核，保留原六次提交和团队核查记录 |
| 2. 个人分支修正与测试 | 反馈组 / 网站后端 | 解决审查表的同步、DTO、跨刷新重试问题；形成可执行的恢复方案。新增精确回归测试，复用已有选文 golden 样例 |
| 3. 三账号工作台联调 | 反馈组 / 选文、笔记、运维 | 用普通成员、另一普通成员、指定审核员走完真实浏览器流程；另测 viewer 和未指定管理员。记录提交号、构建模式、结果与截图。笔记组确认私人报告入口文案与保存去向；向 AI 组交付本人只读示例 |
| 4. 周期分析与发布门禁 | 反馈组 / 内容审核、生成端维护人 | 第一阶段数据稳定后确定每周或每两周节奏、证据获取方式及审批人。按有效修订冻结批次、去重、对照原始证据、人工复核、形成候选。独立 holdout 通过且 `passed_thresholds=true`、来源与 producer-lock 匹配、材料仍有效、人工批准和回滚点就绪，才能记录发布。实际结果由回执回写 |
| 5. 一次性团队交付 | WMASTER123 / KazzeMaru | 在个人仓库整理最终差异，排除个人专题与无关格式改动，核查与团队最新基线的兼容性。集中更新已有草稿或交付单一最终 PR，附接口说明、权限矩阵、测试记录、已知限制与回滚方法 |

| 基本验收组 | 关键用例 |
| --- | --- |
| 功能与原文 | 两类评价、“其他”空白、长度边界、相同句出现在不同段、emoji、伪造摘录、失效版本；编辑时重新核验，撤回删除可在来源失效后完成 |
| 权限与隐私 | 未登录、账号切换、双用户不可互读、viewer 禁写、未指定管理员不能审核、CSRF、失效会话、内部备注隔离、私人研究报告禁止进入公共队列 |
| 一致性 | 重放、并发修改和并发审核冲突、提交后重启重读、撤回退出有效统计、删除后回执不能复活、分页及时间边界、恢复和导出竞态 |
| 前端体验 | 键盘可操作、焦点可回到触发按钮、错误可读、加载中防重复点击、深浅主题、窄屏和宽屏布局、审核与读者视图、打开固定版本原文 |
| 第二阶段 | 同一问题多条反馈去重但可追溯；证据不足待补证；样例覆盖评测未达标、非 holdout、基线变动、材料已撤回、缺审批和缺回滚点，均须阻断发布 |

### 验证记录

2026-12-03 在功能基线 `3d2b752` 重新运行：后端反馈及原文 32 项通过，前端反馈、选文、导航及账号菜单 134 项通过，反馈 Python 模块和测试通过 Ruff。后端测试有一条 TestClient 依赖弃用提示。此前 `77d8b3f` 的 Linux 回归为网站独立后端 3335 项、前端 Vitest 2097 项通过，另有两组 Node 测试 70 和 20 项通过，工作台模式构建通过。上述数字各有对应版本。尚待补录真实部署、多账号浏览器验收、备份恢复演练和周期处理测试。

在仓库根目录可复跑针对性测试：

```sh
python -m pytest -c server/pyproject.toml server/tests/test_content_feedback.py server/tests/test_public_content_source.py
npx vitest run src/pages/content-feedback.test.tsx src/pages/public-content-source.test.tsx src/pages/workbench-navigation.test.ts src/shell/WorkbenchAccount.test.tsx
```

后续每个里程碑在本节追加日期、提交、覆盖的验收组、命令与结果，并在审查表中更新未决项。运维和负责人在周期、发布授权及恢复策略确定后记录相应决定。

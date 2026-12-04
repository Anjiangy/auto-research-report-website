# 私人笔记功能 · 后端验收清单（交给有后端环境的同学）

> 用途：在**真实后端 + 真实账号**下，把 issue #5「私人笔记：选文记录、笔记管理与原文回溯」的验收走完并留证。
> 我们这边（前端）已完成实现与自测，但本机连不到后端，因此双账号隔离、多日期日报、409/410/413、幂等重试等只能在你的环境验证。

- 代码：`feat/private-notes-public-selection`（`Anjiangy/auto-research-report-website`）
- 顶端提交：`9b09e33`（squash 后），基线 `6f60521`
- PR：`KazzeMaru/auto-research-report-website#8`（当前 closed，验收通过后重开）
- 改动范围：仅前端公共阅读器（`PublicContentSelection`、`PublicNotesDrawer`、`PublicNotesMarks`、两个 reader 的挂载、相关测试）；**服务端零改动**
- 本地自测：`npx vitest run` 相关 66 通过、`npm run build` 通过、sealed 构建校验通过、单账号浏览器保存/刷新通过

---

## 一、环境准备（请按顺序）

1. **服务端**
   - Python 3.11+，安装 `server[dev]`。
   - **全新数据库必须先迁移到 v4**，否则 `/api/notes/v1/*` 全部 404：
     ```bash
     python -c "from research_workbench.agent_storage import migrate_control_plane_to_v4; print(migrate_control_plane_to_v4('<data>/workbench.sqlite3'))"
     ```
     期望 `upgraded=True, workbench_schema_version=4`。
   - 单写者：同一个 data 目录只允许一个 runner（重复启动会报 `Research data directory is already in use`）。
   - 目录/文件权限：目录 `0700`、文件 `0600`（含 `site.json`）；否则启动报 `Startup refused: verify private configuration...` 或 `ControlSchemaError: unsafe Control-Plane file type, links, or permissions`。

2. **前端（sealed 构建）**
   ```bash
   # 构建脚本要求 origin 指向 intellistream 仓库
   git remote set-url origin https://github.com/intellistream/auto-research-report-website.git
   node scripts/build-workbench.mjs --output /tmp/web
   git remote set-url origin https://github.com/Anjiangy/auto-research-report-website.git
   ```
   - 输出目录必须**不存在**（`artifacts are immutable`）。
   - 产物根目录必须含 `workbench-release.json`（`sourceCommit` 40 位 hex），否则静态服务启动即失败。

3. **`site.json` 关键项**（模板）
   ```json
   {
     "WORKBENCH_ORIGIN": "http://<host>:<port>",
     "WORKBENCH_ALLOW_LOOPBACK_HTTP": "1",
     "WORKBENCH_DATA_DIR": "<data>",
     "WORKBENCH_WEB_DIR": "<web>",
     "WORKBENCH_ARTIFACT_ROOT": "<artifacts>",
     "WORKBENCH_MINIMUM_FREE_BYTES": "0",
     "WORKBENCH_GITHUB_CLIENT_ID": "local-dev",
     "WORKBENCH_GITHUB_CLIENT_SECRET": "local-dev-secret",
     "WORKBENCH_BOOTSTRAP_GITHUB_ID": "1",
     "WORKBENCH_MAINTENANCE": "0"
   }
   ```

4. **启动与自检**
   ```bash
   python -m research_workbench.runner --config <site.json> --port 8099
   curl -i http://127.0.0.1:8099/            # 200，返回站点首页
   curl -i http://127.0.0.1:8099/api/session # 401（未登录）
   ```

5. **两个账号**（local auth）
   ```bash
   # 注册（201）
   curl -sS -c jar -b jar -H "Origin: http://127.0.0.1:8099" -H "Content-Type: application/json" \
     -d '{"username":"alice","password":"<pwd>","display_name":"Alice"}' \
     http://127.0.0.1:8099/auth/local/register
   # 登录（200，返回 session 与 csrf_token）
   curl -sS -c jar -b jar -H "Origin: http://127.0.0.1:8099" -H "Content-Type: application/json" \
     -d '{"username":"alice","password":"<pwd>"}' \
     http://127.0.0.1:8099/auth/local/login
   ```
   - **必须带 `Origin`**，缺了返回 403。
   - 建议 alice=`researcher`（可写）、bob=`viewer` 或另一个 researcher（验证隔离）。

6. **两篇不同日期的日报**
   - 例如 `2026-11-30` 与 `2026-12-01`，各至少有一个可解析的 block。
   - 每篇的笔记身份是 `daily:<date>@<report.json 的 sha256>`；请把这两个值一起提供。

---

## 二、接口速查（前端实际调用形态）

所有调用：`credentials: include`；写请求需 `X-CSRF-Token`（登录返回的 `csrf_token`）+ `Idempotency-Key`。

| 用途 | 方法与路径 |
| --- | --- |
| 会话 | `GET /api/session` |
| 选文核验 | `GET /api/notes/v1/public-source?dailyReportId=<id>&anchor=<anchor>` |
| 列表 | `GET /api/notes/v1/items?sourceApp=workbench-web&limit=100[&cursor=…][&includeTombstones=true]` |
| 单条 | `GET /api/notes/v1/items/<externalNoteId>?sourceApp=workbench-web` |
| 保存/新建/编辑 | `PUT /api/notes/v1/items/<externalNoteId>?sourceApp=workbench-web`，body 为 `PrivateNoteUpsertEvent`（见 `docs/contracts/notes-integration/notes.openapi.yaml`） |
| 删除 | `DELETE /api/notes/v1/items/<externalNoteId>?sourceApp=workbench-web`，header `X-Note-Version: <n>` |

- 前端生成的 upsert body 可直接在浏览器 DevTools → Network 里复制（字段以实际为准）。
- 列表接口**没有** `dailyReportId` 参数；前端按 `sourceApp=workbench-web` 拉取（最多 10 页 × 100）后按 `target.dailyReportId` 过滤。这是已知设计，不是缺陷。

---

## 三、验收用例（逐条打勾并留证）

> 每条请记录：请求 URL、status、`X-Request-ID`、关键响应字段、截图。判定：PASS / FAIL / BLOCKED。

### A. 账号与隔离
- [ ] **A1 未登录**：无 cookie 调 `GET /api/notes/v1/items` → 401。
- [ ] **A2 双账号隔离**：alice 建一条笔记；bob 登录后 `GET items` 看不到；bob 直接 `GET /items/<alice的id>` → 404。页面侧：bob 打开同一日报，右侧「笔记」里无 alice 的条目。

### B. 保存与重开
- [ ] **B1 保存**：alice 在日报 1 选文 → 添加笔记 → 填写正文 → 保存；响应 `status` 为 `applied`、`version` 1，返回 `noteId`/`requestId`。
- [ ] **B2 刷新持久化**：整页刷新后重新登录态仍在，列表出现该笔记，点「查看原文」跳到同一版本同一段落、选区恢复。
- [ ] **B3 重新打开**：关闭抽屉再打开，列表内容与计数正确（同段多条显示数字角标）。

### C. 编辑、删除与版本
- [ ] **C1 编辑**：改正文保存 → `version` 递增到 2；刷新后内容为新值。
- [ ] **C2 旧版本冲突**：用 `version:1` 再 PUT（手工 curl）→ 409，`code=version_conflict`；UI 侧用两个标签页模拟：A 标签保存后，B 标签用旧版本保存 → 提示冲突且内容保留、可「重新加载」后重存。
- [ ] **C3 删除**：DELETE 带 `X-Note-Version:2` → `status=deleted`；列表消失；`includeTombstones=true` 能看到 `deletedAt`。
- [ ] **C4 删除幂等/旧版本**：DELETE 缺 `X-Note-Version` → 422；用过期版本删除 → 409。

### D. 幂等与重试
- [ ] **D1 同 key 同 body**：两次相同 `Idempotency-Key` + 相同 body → 第二次返回同一 `requestId`/`noteId`，不产生第二条。
- [ ] **D2 同 key 不同 body**：换正文但复用 key → 409 `idempotency_conflict`。
- [ ] **D3 删除后旧请求不复活**：删除后再重放旧的 upsert → `source_deleted`/409，列表不恢复。

### E. 多日期
- [ ] **E1**：日报 1 与日报 2 各建一条笔记；分别在各自页面看到（不串页）。
- [ ] **E2**：日报 2 的笔记在日报 1 的抽屉里不出现；`dailyReportId` 前缀日期正确。
- [ ] **E3**：同一日报的不同版本（若可造）：旧版本笔记仍可打开原文（跨版本跳转允许，UI 会提示版本不同）。

### F. 内容边界
- [ ] **F1 中文/emoji/加粗/链接**：摘录与正文含这些字符时保存、回放、跳转均不破坏（注意：摘要截断按码点，不应劈开 emoji）。
- [ ] **F2 长正文**：正文 50,000 字可保存；> 50,000 字 UI 拒绝。
- [ ] **F3 载荷上限**：手工构造 > 128 KiB 的请求 → 413，UI 显示「内容过长」而非静默失败。
- [ ] **F4 摘录上限**：摘录 > 20,000 码点 → 422（后端已有校验）。

### G. 失败提示
- [ ] **G1 断网/500**：保存失败显示可读错误；重试不产生重复笔记。
- [ ] **G2 409/410/413**：分别验证 UI 文案（版本冲突 / 原文不可用 / 内容过长），且编辑器内容不丢。

### H. 下载与静态一致性
- [ ] **H1 sealed 站点**：`/workbench-release.json` 的 `sourceCommit` 与部署提交一致；静态服务不返回 404。
- [ ] **H2 静态预览**：未启用工作台模式时，笔记抽屉/角标不出现（仅阅读不受影响）。

### I. 回归
- [ ] **I1 私人笔记**：`/#/workbench` 原有私人笔记的列表/编辑/删除不受影响。
- [ ] **I2 前端检查**：`npx vitest run` 相关 66 通过；`npm run build` 通过。
- [ ] **I3 服务端检查**（可选）：`pytest tests/test_notes_memory_and_rbac_api.py tests/test_public_content_source.py` 全绿。

---

## 四、已知限制（不要当缺陷报）

1. 列表没有 `dailyReportId` 过滤，前端拉 `sourceApp=workbench-web` 后本地过滤（最多 1000 条）；条目非常多时需要服务端过滤，另开小 PR。
2. 跨版本跳转允许，但会提示「笔记来自另一个版本」；删除仍可用。
3. `color="none"`（无高亮）的笔记不画底色，但角标与列表仍出现。
4. 角标按**段落后缀**合并：同一 block 多条笔记显示一个数字角标，点开是该段全部笔记。
5. 评审里的 P2/P3 未做：焦点陷阱完整化、服务端过滤、冲突的浏览器自动化用例。

---

## 五、请回传给我的信息

- 服务端提交/版本、`workbench_schema_version`、部署的 sealed `sourceCommit`
- 两个账号（用户名即可，不要发密码）与角色
- 两篇日报的日期 + `dailyReportId`（`daily:<date>@<sha256>`）
- 本清单勾选结果（PASS/FAIL/BLOCKED）+ 对应 `X-Request-ID`、截图、失败时的响应体
- 如失败：浏览器 Network 里的请求（URL、headers、body）与后端日志对应行

---

## 六、快速自检脚本（可选）

```bash
BASE=http://127.0.0.1:8099
ORIGIN=$BASE
JAR=/tmp/notes.jar
login() {
  curl -sS -c $JAR -b $JAR -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
    -d "{\"username\":\"$1\",\"password\":\"$2\"}" $BASE/auth/local/login
}
csrf() { curl -sS -c $JAR -b $JAR -H "Origin: $ORIGIN" $BASE/api/session | python -c 'import json,sys;print(json.load(sys.stdin)["csrf_token"])'; }
login alice '<pwd>' >/dev/null
TOKEN=$(csrf)
curl -sS -b $JAR -H "Origin: $ORIGIN" "$BASE/api/notes/v1/items?sourceApp=workbench-web&limit=5" | head -c 400
```

注：`PUT/DELETE` 还需 `-H "X-CSRF-Token: $TOKEN"`，写请求带 `-H "Idempotency-Key: <uuid>"`。

# TweetVault 需求与开发交接文档

> 用途：交给后续 AI Agent / 开发者接手 TweetVault，作为产品需求、数据模型约定、前后端行为规范和当前问题清单。
>
> 重要说明：本文档根据此前开发对话整理，记录的是用户明确提出或认可的需求，以及对话中讨论过的目标设计。它**不代表当前仓库中的所有功能都已实现或通过测试**。此前多轮修改中出现过不匹配的组件 props、错误的布局代码和被 Markdown 破坏的代码片段。接手时必须先阅读当前仓库源码，以实际代码、数据库和运行结果为准，不要直接照搬历史聊天中的旧代码。

---

## 1. 项目定位

**TweetVault** 是一个用于归档、检索和浏览 X（Twitter）推文的个人归档工具。

核心目标：将推文内容、作者资料、图片/视频等媒体保存到自己的系统中，而不是仅保存一个外链。归档后应能在 Timeline 中浏览，并进入单条 Archive Detail 查看完整内容、媒体、标签、评论及归档时间。

产品核心实体：

- **User**：推文作者。这里的 User 指 X 平台作者资料，不等同于 TweetVault 的登录用户。
- **Archive**：一条被保存的推文。
- **Media**：推文附件，可以是图片或视频。
- **Tag**：归档标签。
- **Comment**：用户对归档添加的个人备注。

产品原则：

1. 同一个 X 作者的多条推文应关联到同一个 User。
2. 归档内容和媒体应尽可能本地保存，减少对 X 原始页面和远端资源的依赖。
3. Timeline 主要用于快速浏览，Detail 用于完整查看和管理。
4. 图片和视频都要遵循 spoiler 预览逻辑，但打开后的查看器按媒体类型提供不同能力。
5. 媒体布局必须稳定，不能因为图片原始尺寸不同导致卡片布局跳动或塌陷。

## 2. 技术栈与目录约定

根据此前对话，项目使用：

### Backend

- Python
- FastAPI
- SQLAlchemy ORM
- Pydantic Schema
- SQLite（开发阶段；接手时核实实际数据库 URL）
- 本地文件存储，通过 FastAPI StaticFiles 提供访问

对话中出现过的后端模块：

```text
backend/
└── app/
    ├── main.py
    ├── models.py
    ├── schemas.py
    ├── crud.py
    ├── database.py
    └── storage.py
```

实际目录和文件名以当前仓库为准。

### Frontend

- React
- TypeScript
- Vite
- React Router
- Axios

对话中出现过的前端模块：

```text
frontend/src/
├── api/
│   ├── client.ts
│   ├── archive.ts
│   └── detail.ts
├── components/
│   ├── TweetCard.tsx
│   ├── MediaGrid.tsx
│   ├── MediaPreview.tsx
│   ├── ImageViewer.tsx
│   └── VideoViewer.tsx
├── pages/
│   ├── Timeline.tsx
│   └── ArchiveDetail.tsx
└── types/
    └── tweet.ts
```

运行命令：

```bash
# 前端：在 frontend 目录执行，不需要 Python venv
npm install
npm run dev

# 后端：在 backend 目录执行，使用 Python venv
source .venv/bin/activate
uvicorn app.main:app --reload
```

Node/npm 依赖与 Python venv 是两套独立环境。

---

## 3. 数据模型需求

以下是目标数据关系。接手时先核对当前 `models.py`、数据库 schema 和实际数据，再做迁移；不要因为字段调整就未经确认直接删除数据库。

### 3.1 User

建议字段：

| 字段 | 类型/约束 | 含义 |
|---|---|---|
| `id` | 主键 | TweetVault 内部 ID |
| `twitter_id` | 字符串，非空，唯一 | X 平台作者稳定 ID，用于作者去重 |
| `username` | 字符串，非空 | X 用户名，不带 `@`；可能变化 |
| `display_name` | 可空字符串 | 作者显示昵称 |
| `avatar_path` | 可空字符串 | 本地头像相对路径，例如 `storage/avatars/user_1.jpg` |

关系：`User 1 : N Archive`。

**去重规则：**

- 必须以 `twitter_id` 为主键型业务标识进行去重，不能仅按 `username` 去重，因为用户名可能修改。
- 创建 Archive 时，先按 `twitter_id` 查找 User。
- 找到则复用原 User，必要时更新 `username`、`display_name` 和头像资料。
- 找不到才创建 User。
- 数据库 `twitter_id` 应有唯一约束。`get_or_create_user` 应考虑并发冲突，不能只依赖“先查询再插入”。
- 同一作者保存多条推文时，所有 Archive 的 `user_id` 都指向同一个 User。

### 3.2 Archive

| 字段 | 类型/约束 | 含义 |
|---|---|---|
| `id` | 主键 | 内部归档 ID |
| `url` | 字符串，建议唯一 | 原推文链接 |
| `tweet_id` | 建议增加，唯一 | 从 X URL 中提取的推文 ID；比 URL 更适合防止重复归档（当前是否已有需检查） |
| `user_id` | 外键 `users.id` | 关联作者 |
| `content` | Text | 推文正文 |
| `tweet_created_at` | 可空 DateTime | 原始推文发布时间 |
| `saved_at` | DateTime，默认当前 UTC 时间 | 保存到 TweetVault 的时间 |

关系：

- `Archive N : 1 User`
- `Archive 1 : N Media`
- `Archive N : M Tag`，通过 `ArchiveTag`
- `Archive 1 : N Comment`

**重复归档规则：**同一条 Tweet 不应重复保存。现有对话中 `url` 已设置过 unique；建议进一步抽取 `tweet_id` 并加唯一约束。创建接口遇到重复时应返回明确错误或现有 Archive，不得静默产生重复记录。

### 3.3 Media

| 字段 | 类型/约束 | 含义 |
|---|---|---|
| `id` | 主键 | 媒体 ID |
| `archive_id` | 外键 `archives.id` | 所属推文 |
| `filename` | 字符串 | 原始文件名或安全化文件名 |
| `file_path` | 字符串 | 本地原文件相对路径 |
| `thumbnail_path` | 可空字符串 | 视频封面/缩略图相对路径；图片可为空 |
| `media_type` | 字符串 | 至少支持 `image`、`video` |
| `size` | 整数 | 文件大小（字节） |
| `spoiler` | 布尔值 | 默认是否需要模糊遮罩 |

关系：`Archive 1 : N Media`。一条推文最多支持 20 个媒体附件（单图原比例 + 多图横向 Carousel）；后端也应校验数量，避免只靠前端限制。

媒体文件本地保存。推荐目录结构：

```text
storage/
├── avatars/
├── media/
└── thumbnails/
```

数据库保存相对路径，不保存机器相关绝对路径。FastAPI 应通过静态文件挂载提供访问，例如 `/storage/...`。路径拼接、文件名清洗、文件覆盖和上传大小限制都要做安全处理。

### 3.4 Tag / ArchiveTag

- `Tag` 保存可复用标签名称。
- `ArchiveTag` 建立 Archive 与 Tag 的多对多关系。
- 同一 Archive 不应重复关联同一个 Tag。
- 支持查询某条 Archive 的标签，以及添加和移除关联。

### 3.5 Comment

- `Comment` 至少包含 `id`、`archive_id`、`content`、`created_at`、`updated_at`。
- 支持创建、列表、更新、删除。
- Comment 是 TweetVault 的个人备注，不应误当成 X 上的原始评论。

---

## 4. 用户与头像需求

### 4.1 作者信息展示

Timeline 和 Archive Detail 都应展示：

- 本地头像
- 昵称：优先 `display_name`，为空时 fallback 到 `username`
- 用户名：显示为 `@username`
- 原始推文发布时间 `tweet_created_at`

所有昵称、用户名和正文必须左对齐。

### 4.2 头像本地存储

目标不是只存外部 `avatar_url`，而是将头像下载/上传到本地：

1. 取得头像源文件（可以来自 X 导出数据、用户上传或导入流程）。
2. 保存到 `storage/avatars/`。
3. 将相对路径写入 `User.avatar_path`。
4. 前端使用后端静态文件地址显示：

```tsx
<img src={`${API_BASE_URL}/${user.avatar_path}`} alt="avatar" />
```

当前对话中讨论过的测试接口：

- `POST /api/users`：创建作者资料（此前版本使用 query 参数；目标应改为 JSON request body）。
- `GET /api/users`：查看所有 User。
- `POST /api/users/{user_id}/avatar/upload`：上传本地头像并更新 `avatar_path`。

正式导入时，头像应由导入流程自动下载，不应要求用户逐个手动上传。

### 4.3 User API 请求结构建议

建议定义 `UserCreate` schema，并使用 JSON Body，而不是把所有字段放在 query：

```json
{
  "twitter_id": "123456789",
  "username": "example",
  "display_name": "Example User"
}
```

头像单独上传或由导入流程下载。

---

## 5. Archive 创建与导入流程

这是项目从手动测试转为实际可用的关键能力。

### 5.1 目标流程

输入一条推文的元数据/导入数据后，系统完成：

```text
Tweet 导入数据
    ↓
解析 tweet_id、url、正文、发布时间
    ↓
根据 twitter_id get_or_create_user
    ↓
下载/更新作者头像，写入 avatar_path
    ↓
创建 Archive，并设置 user_id
    ↓
下载图片/视频原文件
    ↓
生成视频 thumbnail（如果是视频）
    ↓
创建 Media 记录
    ↓
Timeline / Detail 可以展示
```

### 5.2 用户去重

`get_or_create_user(db, twitter_id, username, display_name, ...)` 应成为通用逻辑。不能每导入一条推文就无条件创建新 User。

已在对话中实现/讨论过该函数，但接手时需要检查：

- `twitter_id` 唯一约束是否真的存在于数据库；
- 更新用户信息时是否会把已有 `avatar_path` 意外清空；
- commit 应尽量由业务事务统一管理；
- 并发插入是否会触发 unique violation；
- 创建 Archive 失败时，是否留下无用的新 User。

### 5.3 Archive 创建接口

目标是创建 Archive 时提供作者的 X 唯一 ID 和资料，由后端自动关联 User，而不是前端先创建 User、再人工抄 `user_id`。

建议请求示例：

```json
{
  "url": "https://x.com/example/status/123456789",
  "tweet_id": "123456789",
  "twitter_id": "987654321",
  "username": "example",
  "display_name": "Example User",
  "content": "Tweet text",
  "tweet_created_at": "2026-08-21T17:51:14Z"
}
```

后端：

1. 验证 Tweet 是否已归档；
2. get-or-create User；
3. 创建 Archive；
4. 返回带 `user` 和 `media` 的 ArchiveResponse。

真实 X 数据获取途径尚未在对话中最终确定。后续 Agent 不应假设已有可用的 X API 凭证或稳定抓取接口。可以先设计可测试的导入 DTO/JSON，再接具体数据源。

---

## 6. Timeline 需求

路由：`/`。

### 6.1 内容

每张 TweetCard 展示：

1. 作者头像（本地 `avatar_path`）
2. 昵称（`display_name`，缺省时显示 `username`）
3. `@username`
4. Post time（原始推文发布时间）
5. Tweet 正文
6. 1–20 个图片/视频附件

Timeline 不必把 Saved time 作为主要信息展示；Saved time 放到 Detail。

### 6.2 Post time 位置

用户希望时间放在卡片 Header 区域，而不是正文或媒体之后。此前讨论后采用的布局为：

```text
头像  昵称                           Post time
      @username

正文
媒体
```

Post time 作为辅助信息，字号较小、颜色较浅、避免换行。Header 在窄屏下应允许合理换行，不能让时间把用户名挤出屏幕。

### 6.3 排序

Timeline 必须按 `tweet_created_at` **倒序**，而不是 `saved_at`。

- 最新发布时间在前。
- `tweet_created_at IS NULL` 的记录放在有时间的记录之后。
- 排序逻辑必须在后端查询中完成，不能只依靠前端显示。
- 同一发布时间可用 `id` 或 `saved_at` 作为稳定次级排序键。

此前 `get_timeline()` 曾按 `saved_at.desc()` 排序，已明确需要改正。

### 6.4 页面宽度

Timeline 内容区与 Archive Detail 必须统一：

```tsx
{
  width: "100%",
  maxWidth: "800px",
  margin: "0 auto",
  padding: "20px",
  boxSizing: "border-box"
}
```

TweetCard 自身 `width: "100%"`、`boxSizing: "border-box"`，不得再设置较小的独立 max-width。

若实际宽度仍不一致，检查：

- `index.css` 中 `#root`、`body` 的 width / max-width / padding；
- `body` 默认 margin；
- App 或 Layout 是否有额外容器；
- Timeline / Detail 是否使用相同页面容器。

建议全局清理默认 margin，并为两个页面复用 PageContainer，但不要为了抽象而改变已有布局。

### 6.5 卡片点击

- 点击卡片非媒体区域，进入 `/archives/{id}`。
- 点击媒体时不得触发 TweetCard 跳转。
- 媒体 Viewer 内部的关闭、切换、播放、缩放操作也不得冒泡导致页面导航。

---

## 7. Archive Detail 需求

路由：`/archives/:id`。

### 7.1 内容

Detail 页面展示：

1. 作者头像、昵称、`@username`
2. Post time（在 Header 区域）
3. 完整正文
4. 全部媒体
5. Tags 列表
6. Comments 列表
7. Saved time（归档时间）

### 7.2 Saved time

- Detail 必须显示 `saved_at`。
- Saved time 不应和 Post time 混淆。
- 建议放在正文/媒体附近或详情 metadata 区域；无论视觉位置如何，字段含义要明确。
- Timeline 重点显示 Post time，Detail 显示 Post time + Saved time。

### 7.3 头像和对齐

- Detail 使用 `avatar_path` 本地头像。
- 昵称、用户名、正文和评论内容左对齐。
- 时间可以在 Header 的右侧作为辅助信息，窄屏时需避免溢出。
- Detail 外层宽度与 Timeline 相同，均为 max-width 800px。

### 7.4 Loading / Error

不能只使用无限期 `Loading...`：

- 加载中显示 Loading。
- 404 显示“Archive 不存在”。
- 请求失败显示错误提示和重试入口。
- `id` 不是有效数字时应显示明确错误。
- 多个请求（Archive、Tags、Comments）应分别处理失败，避免某个 Tag 请求失败导致整个页面不可用。

---

## 8. Media 系统需求

Media 是目前最需要优先稳定的模块。近期多轮修改导致 MediaGrid、MediaPreview、ImageViewer 的 props 和尺寸逻辑不一致，并出现过图片无法显示的问题。接手 Agent 应先修复并测试这一模块，不要继续在错误版本上追加功能。

### 8.1 媒体类型

至少支持：

- `image`
- `video`

`media_type` 应在后端上传时可靠判断，不能只依靠某个前端猜测。建议结合 `UploadFile.content_type`、扩展名和允许类型列表验证。未知/不支持格式应返回明确错误，不应默认为 image。

### 8.2 文件本地存储

- 图片和视频原文件保存在本地 storage。
- 数据库 `file_path` 保存相对路径。
- 视频缩略图由 `thumbnail_path` 指向本地图片。
- 媒体访问地址由统一 API_BASE_URL 与相对路径拼接，避免在多个组件里硬编码不同 host。
- 上传过程应处理安全文件名、同名覆盖、文件大小、部分写入失败和数据库事务失败。

### 8.3 Spoiler 交互

图片和视频使用统一 spoiler 交互：

**初始状态（`media.spoiler === true`）**

- 预览内容呈模糊状态，而不是纯黑遮罩。
- 中间可显示简洁的 `Click to reveal` 提示。
- 点击媒体主体第一次：仅解除遮罩，不打开 Viewer。

**已揭示状态**

- 点击媒体主体：打开对应 Viewer。
- 右上角或右下角提供一个小型 Hide 按钮。
- 点击 Hide：重新恢复模糊遮罩。
- Hide 按钮必须 `stopPropagation()`，不能同时打开 Viewer 或触发 TweetCard 跳转。

遮罩恢复目前至少要求在前端交互中可用。是否将 Hide 操作持久化到数据库，需要核实现有 `toggle_media_spoiler` API；不能在没有 API 的情况下假设本地 state 会永久保存。

`MediaPreview` 应只负责单个媒体的预览、revealed/hidden 状态和点击回调；Viewer 状态由父层统一管理。

### 8.4 图片/视频点击流程

图片：

```text
模糊预览
  └─ 点击主体 → 清晰缩略图
       └─ 再次点击 → ImageViewer 原图
```

视频：

```text
模糊视频封面
  └─ 点击主体 → 清晰视频封面
       └─ 再次点击 → VideoViewer
            ├─ 播放 / 暂停
            ├─ 拖动进度条
            ├─ 音量调节
            └─ 全屏
```

视频列表预览不应直接显示一排原生 `<video controls>`，避免播放器控件与外层点击行为冲突。

### 8.5 媒体数量与布局

每条 Archive 最多 20 个媒体。**已确认采用新规范（对齐 X 官方最新 Carousel 形式）**：

#### 1 个媒体

- 单张图片按原始宽高比例展示，宽度填充内容区，设置合理 `max-height`（不裁剪、不塌陷）。
- 单视频在存在缩略图时按自然比例展示封面；无缩略图时展示带最小高度的视频占位卡片，不塌陷。

#### 2–20 个媒体（横向 Carousel）

- 采用 X 官方最新的**横向可滑动轮播条（Horizontal Carousel）**，而非早期固定 2/3/4 格拼图。
- 每张幻灯片统一高度，宽度按媒体原始宽高比自适应（并做合理比例钳制，兼顾竖图与宽图），支持水平滚动与 `scroll-snap` 吸附。
- 提供左右切换箭头、底部圆点指示器以及 `当前 / 总数` 计数。
- Carousel 内的滑动、箭头与圆点点击均阻止事件冒泡，不得误触发卡片跳转 Detail。

布局实现要点：

- 由 `MediaGrid` 统一负责单图容器或横向 Carousel 布局与 Viewer 状态管理。
- `MediaPreview` 在 `carousel` 模式下填满幻灯片容器（`object-fit: cover`），在 `single` 模式下走自然比例路径（`height: auto; object-fit: contain`）。
- 禁止在 `MediaPreview` 中硬编码固定 `aspectRatio: 16/9` 覆盖外层布局。

### 8.6 ImageViewer 图片查看器

必须恢复并稳定以下能力：

1. 去除 spoiler 后，再次点击预览打开原图。
2. 点击右上角 X 关闭。
3. 按 `Escape` 关闭。
4. 左右方向键切换附件。
5. 点击左右箭头按钮切换。
6. 显示当前张数，例如 `2 / 4`。
7. 鼠标滚轮放大/缩小。
8. 放大后按住鼠标左键拖动图片；移动过程中图片实时跟随，松开后停留在当前位置。
9. 切换图片后缩放和位移重置为初始值。
10. 提供恢复遮罩入口（由 MediaPreview 的 Hide 小按钮负责，不要求在 Viewer 内重新设计一套遮罩逻辑）。

拖动实现验收重点：

- 禁用浏览器原生图片拖拽（例如 `draggable={false}`）。
- 使用 Pointer Events / pointer capture 或可靠的全局 pointermove + pointerup。
- 按下时记录 pointer 起点和图片位置；按住移动期间持续更新；pointerup 后停止。
- 不得出现“松开后图片才开始粘着鼠标”或“必须再点击一次才停”的问题。
- `userSelect: none`、`touchAction: none` 可用于避免浏览器默认行为。

### 8.7 VideoViewer 视频查看器

- 独立于 ImageViewer。
- 展示原始视频文件，而不是 thumbnail。
- 使用原生 `<video controls>` 或可靠播放器，必须支持播放/暂停、进度条拖动、音量调整和全屏。
- 关闭按钮和 Escape 关闭。
- 播放控件点击不能触发关闭或卡片导航。
- 进入 Viewer 后是否自动播放可作为 UX 决策；若自动播放失败，应允许用户点击播放。
- 如果同一条推文含混合图片/视频，左右切换逻辑应由统一的媒体查看器状态协调，切换到不同类型时渲染对应播放器。

### 8.8 视频缩略图

前端已预留 `thumbnail_path` 概念，但此前没有确认自动生成已经完成。

目标：

```text
上传 video.mp4
    ↓
保存原始视频 file_path
    ↓
FFmpeg 抽取一帧
    ↓
保存 thumbnail_path
    ↓
Timeline / Detail 显示缩略图
    ↓
点击打开 VideoViewer 播放原视频
```

FFmpeg 的安装、调用、失败处理和缩略图路径都需要实现并测试。若没有生成缩略图，前端应该显示明确的 fallback（例如视频占位图/图标），不能把 `.mp4` 路径当成 `<img src>`。

---

## 9. 前端组件职责与接口契约

近期发生过多个 props 不一致问题，接手 Agent 应先统一接口，所有调用处一起修改。

推荐职责：

### `TweetCard`

- 展示单条 Archive 摘要。
- 卡片非媒体区域点击进入 Detail。
- 媒体区域阻止事件冒泡。
- 不承担 Viewer 内部状态。

### `MediaGrid`

- 接收 `media: Media[]`。
- 按 1–20 个数量布局（单图自然比例 / 多图横向 Carousel）。
- 管理当前被查看的媒体 index。
- 打开 ImageViewer / VideoViewer 或一个统一 MediaViewer。
- 负责切换媒体类型时仍保持正确 index。

### `MediaPreview`

- 接收单个 `media` 和点击回调 `onClick`。
- 本地管理当前预览是否被 spoiler 遮罩。
- 显示图片缩略图或视频 thumbnail。
- 显示 Hide 按钮。
- 不应直接创建多个 Viewer。

### `ImageViewer`

推荐 props 契约：

```ts
interface Props {
  media: Media[];
  index: number;
  onClose: () => void;
  onChange: (index: number) => void;
}
```

如果最终由 ImageViewer 自己维护 index，则不要同时在 MediaGrid 维护另一份不同步的 index。必须选择一种单一状态所有权。

### `VideoViewer`

如果需要支持跨混合附件切换，推荐接收整个 `media: Media[]`、`index`、`onChange`、`onClose`，并在内部渲染当前 video；或者由统一 `MediaViewer` orchestrator 根据当前媒体类型渲染 ImageViewer/VideoViewer。不要让 MediaGrid 传 `Media[]`，而 VideoViewer 实际只声明接收 `Media`。

### 避免的错误

- `MediaGrid` 传 `media={media}`（数组），但 Viewer props 声明 `media: Media`（单个对象）。
- `MediaPreview` 调用 `onClick`，但 Props 没有声明 `onClick`。
- `MediaPreview` 自己 import Viewer，同时 MediaGrid 又创建 Viewer，导致重复 Viewer。
- 所有组件分别维护 viewer index，状态不一致。
- MediaPreview 统一固定 `height: 100%`，但单图父级没有确定高度。

---

## 10. 后端 API 需求清单

以下路径是此前对话中出现过的路径或目标接口；接手时核实当前 `main.py` 路由注册，避免重复定义。

| 方法 | 路径 | 用途 | 状态说明 |
|---|---|---|---|
| `GET` | `/api/users` | 列出作者资料，便于调试/选择 | 对话中已要求添加，需核实 |
| `POST` | `/api/users` | 创建 User | 曾用 query 参数；目标改 JSON Body |
| `POST` | `/api/users/{user_id}/avatar/upload` | 上传并本地保存头像 | 已讨论/给过实现，需核实运行 |
| `POST` | `/api/archives` | 创建 Archive，并关联或自动创建 User | 当前目标是按 twitter_id 自动去重关联 |
| `GET` | `/api/timeline` | 返回 Timeline 归档列表 | 已有使用记录；检查 user/media eager loading 和排序 |
| `GET` | `/api/archives/{id}` | 获取详情 | 应返回 user、media |
| `POST` | `/api/archives/{archive_id}/media/upload` | 上传图片/视频 | 已讨论，需检查真正的文件检测与保存逻辑 |
| `GET` | `/api/archives/{id}/tags` | 获取某条 Archive 的标签 | 对话中前端使用过 |
| `GET` | `/api/archives/{id}/comments` | 获取评论 | 对话中前端使用过 |

还需要确认/完善：

- Tag 添加、移除接口。
- Comment 创建、更新、删除接口。
- Media spoiler 持久化切换接口（如果希望 Hide 状态跨刷新保存）。
- Archive 搜索接口及 query 参数。
- User 单条查询、更新接口（按实际管理需求决定）。

### 10.1 查询响应

Timeline / Detail 的 Archive 响应应包含嵌套 User 和 Media：

```json
{
  "id": 1,
  "url": "https://x.com/.../status/123",
  "user": {
    "id": 1,
    "twitter_id": "987654321",
    "username": "example",
    "display_name": "Example User",
    "avatar_path": "storage/avatars/user_1.jpg"
  },
  "content": "Tweet text",
  "tweet_created_at": "2026-08-21T17:51:14Z",
  "saved_at": "2026-08-31T02:30:00Z",
  "media": [
    {
      "id": 10,
      "filename": "clip.mp4",
      "file_path": "storage/media/clip.mp4",
      "thumbnail_path": "storage/thumbnails/clip.jpg",
      "media_type": "video",
      "size": 123456,
      "spoiler": true
    }
  ]
}
```

这是目标示例，不代表当前 API 已完全如此。

---

## 11. 搜索需求

此前 `crud.py` 中出现过这些筛选条件：

- `author`：按 User.username 搜索（不要再访问已废弃的 `Archive.author`）。
- `keyword`：正文关键词。
- `tag`：标签名称。
- `comment`：评论内容。
- `tweet_start` / `tweet_end`：推文发布时间范围。
- `saved_start` / `saved_end`：归档时间范围。

后续可扩展：

- 按 User 筛选。
- 按媒体类型 image/video 筛选。
- 只看带媒体的 Archive。
- 更完整的全文搜索与排序。

前端 Search UI 尚未在此前对话中完成，属于后续功能。

---

## 12. 时间与时区

- `tweet_created_at`：X 原始推文发布时间。
- `saved_at`：TweetVault 归档时间。
- Timeline 按 `tweet_created_at DESC` 排序；NULL 放最后。
- Timeline 卡片 Header 显示 Post time。
- Detail 显示 Post time 和 Saved time。
- 前端可用 `toLocaleString()` 转换为浏览器本地时区展示。
- **后端应明确保存时区语义**：建议统一存 UTC、使用 timezone-aware datetime，并在 API 序列化时带 `Z` 或 offset。当前模型曾使用 `datetime.utcnow`（naive datetime），这可能导致前端把无时区字符串当本地时间解析。接手 Agent 应审查并统一，不要仅在前端格式化来掩盖错误。

---

## 13. 当前开发状态（已核实更新）

| 模块 | 实现内容 | 当前状态 |
|---|---|---|
| User 模型与去重 | `twitter_id UNIQUE`、`get_or_create_user`、智能头像去重更新与 `user_profile_history` 曾用名/头像关联 | 已完成并测试通过 |
| User 头像本地化 | `storage/avatars`、上传/自动下载并保留历史头像、前端本地头像 + 首字母 fallback | 已完成并测试通过 |
| Archive / 迁移 | `tweet_id UNIQUE`、`UTCDateTime`、`media.sha256`、`comment_history`、SQLite 自动备份与无损迁移 | 已完成并测试通过 |
| Timeline | 按 `tweet_created_at DESC`（NULL 在后）排序、800px 容器、分页加载（`X-Total-Count`）、按作者/历史名/标签筛选 | 已完成并测试通过 |
| Archive Detail | 800px 容器、Post/Saved time、Archive 编辑、Tag/Comment（含修改历史）/Media 管理、作者历史身份面板 | 已完成并测试通过 |
| Library 整理与维护 | `/library` 作者/标签统计管理、JSON 全量备份导出、本地存储巡检与安全孤儿文件清理 | 已完成并测试通过 |
| 媒体预览与布局 | 单图自然比例 + 多图（最多 20）横向 Carousel（新规范）、Spoiler 模糊/揭示/Hide | 已完成并测试通过 |
| 统一 MediaViewer | Portal 全屏查看器、ImageViewer 滚轮/按钮缩放与 Pointer Capture 拖动、VideoViewer 原生控件 | 已完成并测试通过 |
| 视频上传与缩略图 | 魔数 + MIME 校验、本地保存、FFmpeg 自动抽帧落盘与无封面 fallback | 已完成并测试通过 |
| Search | 多条件检索（关键词、当前/历史作者名与昵称、标签、备注、媒体类型、有无媒体、发布/归档时间范围） | 已完成并测试通过 |
| Import | URL 一键解析预览（IPv4 优先连接池 + 并发下载 + 预览代理）+ 手动表单 + 结构化 JSON 批量导入 | 已完成并测试通过 |
| 浏览器扩展一键收藏 | `extension/` Manifest V3（Chrome/Edge），被动只读捕获公开推文与已关注锁推的图文/视频，零 Cookie 读取 | 已完成并测试通过 |

---

## 14. 接手后的建议开发顺序

按依赖和风险排序，不建议同时改动所有模块。

### P0：先恢复当前代码一致性和图片展示

1. 阅读当前完整前后端仓库；核对 `models.py`、`schemas.py`、`main.py`、`storage.py`、`crud.py` 与全部前端组件。
2. 检查 `MediaResponse` 返回字段是否与 TypeScript `Media` 完全一致：`id`、`filename`、`file_path`、`thumbnail_path`、`media_type`、`size`、`spoiler`。
3. 在 Network 检查 Timeline 响应中的 `file_path`、`media_type`；直接访问后端静态 URL，确认 200 和正确 MIME。
4. 先让**单图**稳定显示（自然比例、父容器不塌陷）。
5. 再依次验证 2、3、4 图布局。
6. 统一 MediaPreview / MediaGrid / ImageViewer / VideoViewer props，消除 TS 错误。

### P1：恢复图片预览完整交互

1. spoiler 模糊遮罩。
2. 首次点击揭示，第二次点击打开原图。
3. 右上角/右下角 Hide 小按钮恢复遮罩。
4. ImageViewer 的关闭、切换、计数。
5. 鼠标滚轮缩放。
6. Pointer Events 拖动；确保按住时实时跟随、松开立即停止。
7. 回归测试单图与多图（最多 20 张）以及 Timeline/Detail 两处入口。

### P2：完成视频支持

1. 后端准确识别并验证视频格式。
2. 视频原文件本地保存。
3. 安装/配置 FFmpeg 并自动生成 thumbnail。
4. MediaPreview 使用 thumbnail，而不是将 mp4 当图片。
5. 实现 VideoViewer 原生 controls：播放、暂停、进度、音量、全屏。
6. 视频 spoiler 交互与图片一致。
7. 测试大文件、格式不支持、缩略图生成失败等情况。

### P3：稳定 User 与 Archive 导入

1. User 的 `twitter_id UNIQUE`。
2. `get_or_create_user` 在事务内可靠工作。
3. 创建 Archive 时自动复用/创建 User。
4. Tweet 去重（建议 `tweet_id UNIQUE`，并兼顾已有 `url UNIQUE`）。
5. 头像自动下载并保存本地。
6. 测试同一作者导入多条推文，users 表只存在一条该作者记录。

### P4：Detail 管理交互

1. Tag 添加/移除。
2. Comment 创建/编辑/删除。
3. 适当显示 saved_at 与 tweet_created_at。
4. 返回 Timeline 导航。

### P5：搜索与导入体验

1. 前端 Search 页面。
2. 按 User、关键词、Tag、Comment、时间范围检索。
3. 确定 X 数据来源（用户提供 JSON、浏览器导出、官方 API 或其他合规来源）。
4. 将解析、下载、去重、入库流程整合为稳定的导入入口。

---

## 15. 每个阶段的验收标准

### User / Archive 去重验收

- 创建同一个 `twitter_id` 的两条 Archive。
- `users` 表只存在一个该 User。
- 两条 Archive 的 `user_id` 相同。
- User 更新用户名后，历史 Archive 仍关联同一个 User。
- 重复导入同一 tweet_id 时不会创建重复 Archive。

### Timeline / Detail 验收

- Timeline 最新 post time 在最前，NULL 时间在最后。
- Timeline 和 Detail 内容区左边界、右边界一致。
- 用户头像、昵称、username 正常显示。
- 昵称为空时 fallback 到 username。
- Post time 位于 Header；Detail 同时显示 Saved time。
- 点击卡片进入 Detail；点击媒体不会触发卡片跳转。

### 图片验收

- 单张图显示完整且不塌陷，保持原比例。
- 多图（2–20 张）采用横向 Carousel 展示，支持水平滑动、左右箭头、圆点指示器与计数，高度协调不抖动。
- spoiler 首次点击揭示，第二次打开 Viewer。
- Hide 按钮恢复遮罩且不冒泡。
- Viewer 的 X、ESC、箭头、左右键、计数、滚轮缩放、按住拖动均正常。
- 拖动松开后立即停止，不能出现光标粘连。

### 视频验收

- 视频上传后 `media_type` 为 `video`。
- 原始视频本地文件可以访问并播放。
- thumbnail 存在时 Timeline 显示封面；不存在时显示 fallback，不尝试 `<img src="*.mp4">`。
- spoiler 解除后再次点击进入 VideoViewer。
- 播放/暂停、进度条、音量、全屏均正常。
- 播放控件不触发外层卡片导航或 Viewer 关闭。

---

## 16. 交给后续 Agent 的工作约定

1. **先读当前仓库，再改代码。** 不要把历史聊天中某个代码片段当成仓库当前版本。
2. 历史对话中 `MediaGrid` 和 `MediaPreview` 曾多次出现 props 不一致；必须全文搜索所有组件调用点，统一接口后再编译。
3. 修改组件接口时，必须同时修改所有使用处。
4. 不要在没有验证数据库路径和备份的情况下删除 SQLite 文件。需要改表时优先使用迁移；开发阶段重建数据库也要先确认测试数据可丢弃。
5. 单图保持自然比例、多图遵循第 8.5 节横向 Carousel 规范，不要固定把图片预览设成 `16:9`。
6. 不要用 `<img>` 直接加载 `.mp4`。
7. `MediaPreview` 不应自行创建多个 Viewer；多图查看状态应有唯一所有者。
8. 后端路径统一保存在数据库中的相对路径，前端用统一 API base URL 生成访问地址。
9. 日期必须明确 UTC 与本地时区语义。
10. 每个阶段先跑后端测试、前端 TypeScript 检查和浏览器人工验收，再提交 Git。
11. 提交信息使用简洁 Conventional Commits 风格，例如：

```bash
git commit -m "fix(frontend): restore media preview rendering"
git commit -m "feat(frontend): restore image viewer interactions"
git commit -m "feat(backend): generate video thumbnails on upload"
```

12. 用户偏好直接、具体、可复制的代码指导；当要求给出修改代码时，优先提供完整文件，并指出修改路径。不要只给零散代码片段，却遗漏需要同步修改的组件。
13. 不确定某项功能当前是否存在时，明确标为“待核实”，不要宣称已完成。

---

## 17. 接手时第一轮应做的检查

在开始新功能前，先执行并记录：

```bash
# 查看项目状态
 git status

# 检查前端依赖与 TypeScript 构建
 cd frontend
 npm install
 npx tsc --noEmit
 npm run build

# 回到后端，确认 Python 环境及依赖
 cd ../backend
 source .venv/bin/activate
 python -m compileall app
```

然后：

1. 核对实际数据库 URL 和表结构。
2. 启动 FastAPI，查看 `/docs` 中实际路由。
3. 调用 `/api/timeline` 和 `/api/archives/{id}`，检查真实 JSON。
4. 检查一条 image、一条 video 的数据库记录及静态文件访问。
5. 在浏览器打开 Timeline，检查控制台和 Network。
6. 先修复图片显示回归，再做其余功能。

---

**交接结论：** 当前最重要的不是继续增加新页面，而是先以最新仓库为准恢复 Media 基础显示和组件契约，然后完成 ImageViewer / VideoViewer，再稳定 User 去重与自动导入流程。上文中的功能状态均需通过实际运行和验收测试确认。

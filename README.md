# 卡牌战将（kapaizhanshi）

自用 **3D 卡牌自走棋**：商店购卡 → 编队整备 → 棋盘部署 → 全自动波次对战，共 **50 波**。基于 **Vite + TypeScript + Three.js**，可在浏览器运行，也可用 **Electron** 打包成 Windows 便携桌面端。

产品名：**卡牌战将** · 包名：`kapaizhanshi` · 版本：`0.1.0` · 协议：[MIT](./LICENSE)

> 协议覆盖本仓库中的自有源码与文档。`userapp/public/` 下的第三方 GLB 等资源可能另有版权，分发时请自行核对。

---

## 项目定位

| 项 | 说明 |
| --- | --- |
| 类型 | 单机、前端自包含的小游戏原型 |
| 玩法核心 | 卡牌选兵 + 防御塔 + 波次自走棋；可选第一人称「枪兵」体验 |
| 目标平台 | Web（开发默认 `http://localhost:5159`）/ Electron 便携包 |
| 后端 | `server/` 目前为空占位，**无联机、无服务端依赖** |
| 文档 | `devdocument/` 记录设计决策与进度；`userapp/README.md` 为客户端快捷说明 |

---

## 仓库结构

```
kapaizhanshi/
├── LICENSE                   # MIT
├── README.md                 # 本文件：项目总览
├── userapp/                  # ★ 游戏客户端（唯一可运行部分）
│   ├── electron/main.cjs     # Electron 主进程
│   ├── public/               # 静态资源（GLB 模型等）
│   │   ├── characters/       # 己方兵种人模
│   │   ├── enemy/            # 敌军模型
│   │   ├── turrets/          # 防御塔模型
│   │   ├── fps/              # 第一人称枪械 / 子弹
│   │   └── weapons/          # 武器模型资源（历史/预留）
│   ├── src/
│   │   ├── main.ts           # 入口，挂载 GameApp
│   │   ├── styles.css        # HUD / 商店 / 背包等 UI
│   │   ├── data/             # 卡牌、防御塔、波次、技能数值
│   │   ├── core/             # 游戏状态机与战斗逻辑
│   │   ├── three/            # Three.js 场景、单位、FPS、特效
│   │   ├── audio/            # Web Audio 程序化音效
│   │   └── ui/               # 合成等 UI 动画
│   ├── package.json
│   └── vite.config.ts
├── server/                   # 预留服务端（暂无实现）
└── devdocument/              # 开发记录与决策备忘
```

---

## 技术栈

- **构建**：Vite 6、TypeScript 5
- **渲染**：Three.js（GLTF 角色 / 防御塔、棋盘、弹道、粒子、CSS2D 等）
- **桌面**：Electron 34 + electron-builder（Windows portable）
- **音效**：浏览器 Web Audio API（`Sound.ts` 程序化生成，无外部音源依赖）

---

## 游玩模式

首页可选两种模式：

### 1. 军团模式（俯视战棋）

经典视角：俯视六列棋盘，准备阶段买卡、编队、落子，开战后场上单位自动移动与攻击。全程俯视，**无**第一人称化身。

### 2. 枪兵模式（第一人称建造 + 射击）

选此模式后立即进入第一人称建造：生成临时枪兵视角，买卡部署后亲自射击清波。

- 建造：`V` 展开/收起编组 · 数字键选编队卡 · `E` 瞄准格子放置 · `回车` 开战 · `空格` 跳跃
- 战斗：`WASD` 移动 · 鼠标射击 · `R` 换弹（弹匣 15 / 备弹无限 / 换弹约 2 秒）；战斗中化身额外 **+500 HP**
- 化身不可手动退出；阵亡结束本视角，或清波后回到建造准备（约 30s 倒计时后自动再开战）
- 快捷键：`N` 商店 · `B` 编队；未在 FPS 内时可点「继续建造」或按 `F` 重新进入建造

---

## 核心玩法循环

```
主菜单选模式
    ↓
准备阶段（商店 · 兵种/防御塔 / 编队 / 布阵）
    ↓
开战（空格/回车）→ 战斗（军团全自动；枪兵可亲自射击）
    ↓
主场全灭？──是──→ 残敌传送至「守护水晶」区（水晶防守）
    │                      ↓
    否                  水晶碎裂 → 失败
    ↓
清场 → 发金 → 下一波准备（首次开战后有约 30s 自动开战倒计时）
    ↓
第 50 波通关 → 胜利
```

### 经济与编队

- 初始金币：**20**
- 每波胜利有金币奖励（波次表内配置，Boss 波更高）
- **商店购入 → 编队**（手牌+上场最多 7；满员需先合成/回收/部署腾位）
- 商店分 **兵种 / 防御塔** 两栏（网格选卡，尽量一屏显示）
- 编队名额上限：**7**（手牌 + 上场合计；临时枪兵化身不占名额）
- 底部编队条仅在准备阶段显示，战斗中隐藏
- 右键棋盘单位「撤回编队」（保留星级，不退金）或回收

### 三合一升星

- 同兵种、同星级 **3 张** 合成更高星：`0 → 1 → 2 → 3`
- 每升 1 星，相对基础属性 **×1.5**（生命 / 攻击 / 治疗量）
- 合成结果回到编队；可跨编队 + 场上计数

### 战斗与水晶防守

- 棋盘：**6 列 × 己方 3 行 / 敌方 3 行**，中间有空隙
- 单位按职业自动索敌、近战/远程/治疗；含碰撞、弹道延迟结算等
- **主场全灭**后，残血敌人传送到偏移的六边 **守护水晶** 区：
  - 水晶：500 HP / 10 攻 / 远程 / 每秒回 2 HP
  - 波间不回满；水晶碎裂判定失败
- 己方阵亡单位仍留在场上，波间回满血继续用；通关或失败后点「返回首页」

---

## 己方兵种（6）

| ID | 名称 | 职业 | 费用 | 模型（characters/） |
| --- | --- | --- | --- | --- |
| shield | 盾卫 | 坦克 | 3 | Worker.glb |
| blade | 刀客 | 近战 | 2 | Punk.glb |
| archer | 弓手 | 远程 | 3 | Adventurer.glb |
| spear | 枪兵 | 远程 | 2 | Swat.glb（亦可 FPS 化身） |
| mage | 术士 | 法师 | 4 | King.glb |
| healer | 医师 | 治疗 | 3 | Casual Character.glb |

数值与攻击间隔、射程、移速见 `userapp/src/data/gameData.ts`。

---

## 防御塔（10）

商店「防御塔」分类；购入进编队后部署。规则要点：

- **固定驻守**（不移动；瞄准时仅炮台旋转，底座不动）
- **每波场上最多 1 座**（撤回后可换另一座）
- 各塔有与名称对应的专属效果（参数见 `userapp/src/data/turretSkills.ts`）

| ID | 名称 | 技能 | 效果摘要 |
| --- | --- | --- | --- |
| turret_emp | EMP 塔 | 电磁脉冲 | 命中后短暂麻痹 |
| turret_flame | 喷火塔 | 持续灼烧 | 短距火焰 + 灼烧 DoT |
| turret_gatling | 加特林塔 | 连发射击 | 高射速，偶发额外弹 |
| turret_cannon | 加农塔 | 爆炸溅射 | 命中对周围溅射 |
| turret_hive | 蜂巢塔 | 蜂群齐射 | 额外攻击附近敌军 |
| turret_lightning | 闪电塔 | 连锁闪电 | 命中后弹跳连锁 |
| turret_missile | 导弹塔 | 导弹爆破 | 慢速导弹 + 大范围爆炸 |
| turret_plasma | 等离子塔 | 减速力场 | 命中后大幅减速 |
| turret_railgun | 轨道炮塔 | 穿透射线 | 直线穿透路径敌军 |
| turret_shield | 护盾塔 | 护盾脉冲 | 友军吸收护盾 + 可反击 |

模型目录：`userapp/public/turrets/`。

---

## 敌军与波次

- **50 波**渐进难度；约每 5 波有一次较强 Boss 波；第 50 波为终局（终焉恶魔 + 进化巨龙等）
- 敌军种类丰富（杂兵 → 坦克/突袭/远程 → 进化体 → Boss），模型在 `public/enemy/`
- 敌人攻防随波次提升（血量与攻击倍率，不靠超出格子的刷怪数量）
- 波次技能系数：`wavePower = 1 + (wave - 1) * 0.04`（约第 50 波 ≈ 2.96）

### 敌军技能（中后期解锁）

| 技能 | 大致解锁波次 | 效果方向 |
| --- | --- | --- |
| 激怒 enrage | 5 | 残血强化 |
| 冲刺 leap | 6 | 突进接近 |
| 再生 regen | 7 | 持续回血 |
| 毒液 spit | 7 | 溅射 DoT |
| 反伤 thorns | 8 | 近战反伤 |
| 分裂弹 multishot | 9 | 多弹道 |

具体单位绑定与参数见 `userapp/src/data/enemySkills.ts`。

---

## 操作速查

### 军团模式（俯视）

| 操作 | 说明 |
| --- | --- |
| `N` / 商店按钮 | 打开商店（兵种 / 防御塔） |
| `B` / 编队按钮 | 打开编队管理（合成 / 回收 / 快速合成） |
| 点编队卡 + 点格子 | 部署；拖拽调整站位 |
| 右键单位 / 编队卡 | 撤回编队 · 合成 · 回收 |
| 空格 / 回车 / 开战 | 开始本波战斗 |
| `M` | 音效开关 |
| Esc | 关闭弹窗 |
| 返回菜单 | HUD 左上「返回」 |

### 枪兵模式（第一人称）

| 操作 | 说明 |
| --- | --- |
| `V` | 展开/收起编组栏 |
| `1`–`9` | 选编队卡 |
| `E` | 瞄准己方格子放置 |
| 回车 / 开战 | 结束建造并开战 |
| 空格 | 跳跃（不是开战） |
| `WASD` + 鼠标 | 移动与射击 |
| `R` | 换弹（空匣也会自动换） |
| `N` / `B` | 商店 / 编队 |
| `F` | 未在 FPS 内时重新进入建造 |

---

## 客户端源码职责

| 路径 | 职责 |
| --- | --- |
| `src/data/gameData.ts` | 兵种、防御塔、敌军、波次、棋盘、水晶、FPS 常量 |
| `src/data/enemySkills.ts` | 敌军技能解锁与强度 |
| `src/data/turretSkills.ts` | 防御塔专属技能参数与文案 |
| `src/core/GameState.ts` | 阶段机、商店、编队、战斗、塔技能、水晶防守 |
| `src/core/unitCollision.ts` | 单位碰撞与攻击触及（防御塔固定） |
| `src/core/projectileFlight.ts` | 弹道飞行时长 |
| `src/three/GameApp.ts` | 主循环、输入、HUD、模式切换、商店 UI |
| `src/three/board.ts` | 棋盘网格与场地光照材质 |
| `src/three/UnitView.ts` / `unitFactory.ts` | 单位视图与工厂 |
| `src/three/characterLoader.ts` | GLB 角色加载 |
| `src/three/turretLoader.ts` | 防御塔加载（底座固定 / 炮台 yaw） |
| `src/three/CombatFx.ts` | 击杀粒子、弹道、技能特效 |
| `src/three/FpsController.ts` | 第一人称控制 |
| `src/three/fpsViewmodelLoader.ts` | FPS 枪械 viewmodel |
| `src/three/crystalZone.ts` | 水晶防守区场景 |
| `src/three/ShopPreview.ts` | 商店 3D 预览 |
| `src/audio/Sound.ts` | 程序化音效 |
| `src/ui/FuseAnim.ts` | 升星合成动画 |
| `electron/main.cjs` | 桌面窗口；开发态加载 Vite，生产态加载 `dist` |

---

## 运行与打包

在 `userapp` 目录下：

```bash
cd userapp
npm install

npm run dev           # 浏览器开发：http://localhost:5159
npm run electron:dev  # Vite + Electron 联调
npm run build         # tsc + vite build → dist/
npm run pack          # 构建并打 Windows portable 包 → release/
```

Electron 开发窗默认 **1280×800**，标题「卡牌战将」；打包 `appId`：`com.local.kapaizhanshi`。

---

## 设计原则（摘自开发记录）

- 战斗全自动；玩家主要决策在准备阶段的购买、合成与站位
- 购买直接进编队；编队条只在准备阶段出现
- 防御塔作为补充火力：固定驻守、一波一座、技能差异化
- 表现以 Three.js 场景 + HUD 为主；角色 / 塔优先 GLB
- 当前为**自用原型**，不以联机或商业发行为目标；`server/` 预留扩展位

更细的决策与勾选进度见 [`devdocument/README.md`](./devdocument/README.md)；客户端精简说明见 [`userapp/README.md`](./userapp/README.md)。

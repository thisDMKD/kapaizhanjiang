# 卡牌战将（自用 · Three.js 3D）

选卡召唤武将 → 波间商店 → 全自动波次对战（35 波）。敌军模型在 `public/enemy/`。中后期敌军带技能（激怒 / 反伤 / 分裂弹 / 冲刺），随波次增强。

首页可选 **军团模式**（俯视战棋）或 **枪兵模式**（第一人称建造 + 射击）。枪兵建造：数字键 1–6 选兵、准星放置、空格开战。

## 运行

```bash
cd userapp
npm install
npm run dev          # 浏览器 http://localhost:5159
npm run electron:dev # Electron 桌面窗
```

## 操作

- 点 **商店**（或按 B）打开弹窗购买；已拥有武将变灰不可再买
- 购买进入 **背包**；点背包卡选中后再点棋盘格子部署（再点同一张可自动部署）
- 拖拽己方单位调整站位
- 右键单位 → 菜单「删除」撤回背包（不退金）
- **开战** / 空格 · **音效** / M · Esc 关闭弹窗
- 阵亡会回到背包，仍可再部署
- 通关或失败后点「再来一局」

## 结构

```
src/data/gameData.ts     # 卡牌、敌人、波次
src/data/enemySkills.ts  # 敌军技能与波次强度
src/core/GameState.ts    # 商店 / 战斗 / 站位
src/audio/Sound.ts       # Web Audio 程序化音效
src/three/GameApp.ts     # 主循环、拖拽、HUD
src/three/CombatFx.ts    # 击杀粒子 / 受击闪白
src/three/board.ts
src/three/unitFactory.ts
src/styles.css
electron/main.cjs
```

# 卡牌战将（自用 · Three.js 3D）

选卡召唤武将 → 波间商店 → 全自动波次对战（50 波）。首页可选 **军团**（俯视战棋）、**枪兵**（第一人称建造 + 射击）、**英雄**（横向推塔）。

更完整的说明见仓库根目录 [`README.md`](../README.md)。

## 运行

```bash
cd userapp
npm install
npm run dev          # 浏览器 http://localhost:5159
npm run electron:dev # Electron 桌面窗
npm run pack         # Windows portable → release/
```

## 操作速览

- **军团**：`N` 商店 · `B` 编队 · 点卡部署 · 空格开战
- **枪兵**：`V` 编组 · `1–9` 选卡 · `E` 放置 · 回车开战 · `WASD` 射击 · `R` 换弹
- **英雄**：选英雄后直接开战 · 右键移动/攻击 · `QWER` 技能 · **点击己方水晶**买增益

## 结构

```
src/data/gameData.ts     # 卡牌、敌人、波次、英雄技能
src/data/enemySkills.ts  # 敌军技能与波次强度
src/core/GameState.ts    # 商店 / 战斗 / 英雄逻辑
src/three/GameApp.ts     # 主循环、输入、HUD
src/three/heroCage.ts    # 英雄瞄准 / 力场罩
src/three/CombatFx.ts    # 战斗特效
src/styles.css
electron/main.cjs
```

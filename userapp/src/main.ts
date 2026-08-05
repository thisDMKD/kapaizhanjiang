import { GameApp } from './three/GameApp'

const root = document.getElementById('game')
if (!root) throw new Error('#game not found')

new GameApp(root)

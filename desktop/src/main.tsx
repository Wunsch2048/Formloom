import './releaseFonts.css'
import './design/reference.css'
import './motion/tokens.css'
import './motion/primitives.css'
import './desktop.css'
import { createRoot } from 'react-dom/client'
import { AppProvider } from './store'
import App from './App'
import { AppRecovery } from './AppRecovery'
import { restorePortraitRecovery } from './portraitRecovery'
void document.fonts.load('600 13px "Sarasa UI SC"', '织形正在启动本机引擎重新连接车辆').catch(() => {})
void restorePortraitRecovery().then(() => {
  createRoot(document.getElementById('root')!).render(
    <AppRecovery>
      <AppProvider>
        <App />
      </AppProvider>
    </AppRecovery>,
  )
})

import './releaseFonts.css'
import './design/reference.css'
import './motion/tokens.css'
import './motion/primitives.css'
import './desktop.css'
import './controls.css'
import './studio.css'
import './artPages.css'
import './photoExtract.css'
import './markLibrary.css'
import './editorDelivery.css'
import './livery3d/livery3d.css'
import './telemetry.css'
import './toastStack.css'
import './commandPalette.css'
import './stepTrack.css'
import './emptyStarter.css'
import './snapshotTimeline.css'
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

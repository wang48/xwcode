import { createRoot } from 'react-dom/client'
import { LoginScreen } from './ui/LoginScreen'
import { useTheme } from './ui/theme'
import { useMobileViewport } from './ui/useMobileViewport'
import './styles/index.css'
import './styles/mobile-connect.css'

const state = new URLSearchParams(location.hash.slice(1))
function MobileConnect() {
  useMobileViewport()
  const theme = useTheme()
  return <LoginScreen theme={theme} loading={false} isMock={false}
    error={state.get('error') || undefined}
    mobileConnect={{
      address: state.get('address') ?? '',
      open: url => location.assign('xwcode://connect?url=' + encodeURIComponent(url)),
      retry: () => location.assign('xwcode://retry'),
    }} />
}

createRoot(document.getElementById('root')!).render(<MobileConnect />)

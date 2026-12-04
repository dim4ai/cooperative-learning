import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { holdNetwork, PausedBanner } from './paused'

holdNetwork()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PausedBanner />
    <App />
  </StrictMode>,
)

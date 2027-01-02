import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { embedRoute } from '../shared/embed.ts'
import { App } from './App.tsx'
import { NewRelease } from './components/NewRelease.tsx'
import { EmbedApp } from './embed/EmbedApp.tsx'
import './styles.css'
import './print.ts'

// The page loaded, so a reload that a missing built file asked for has done its work (index.html).
try {
  sessionStorage.removeItem('orrery.reloaded')
} catch {}

const client = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } } })

// A form or a run inside another product's page is that alone, with none of the app around it.
const embedded = embedRoute(location.pathname)
if (embedded) document.documentElement.dataset.embed = ''

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      {embedded ? (
        <EmbedApp route={embedded} />
      ) : (
        <>
          <App />
          <NewRelease />
        </>
      )}
    </QueryClientProvider>
  </StrictMode>,
)

import React from 'react'
import {createRoot} from 'react-dom/client'
import './style.css'
import App from './App'
import { I18nProvider } from './i18n'
import { initOpsStore } from './store/opsStore'
import { initDialogsStore } from './store/dialogsStore'

// Install the backend event subscriptions (operation queue, password prompts)
// once, before the app mounts.
initOpsStore()
initDialogsStore()

const container = document.getElementById('root')

const root = createRoot(container!)

root.render(
    <React.StrictMode>
        <I18nProvider>
            <App/>
        </I18nProvider>
    </React.StrictMode>
)

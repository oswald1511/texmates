import { createApp } from 'vue'
import './style.css'
import App from './App.vue'
import router from './router'

try {
  if (localStorage.getItem('texmates-theme') === 'light') document.documentElement.dataset.theme = 'light'
} catch { /* El tema oscuro funciona sin almacenamiento local. */ }

createApp(App).use(router).mount('#app')

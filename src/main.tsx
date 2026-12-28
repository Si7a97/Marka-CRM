import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {GhlGroupInboxPage} from './pages/GhlGroupInboxPage.tsx';
import './index.css';

// The GoHighLevel Marketplace Custom Page is served at /ghl (embedded iframe).
const isGhlEmbed = window.location.pathname === '/ghl' || window.location.pathname.startsWith('/ghl/');

createRoot(document.getElementById('root')!).render(isGhlEmbed ? <GhlGroupInboxPage /> : <App />);

import { App } from './ui/app';

const app = new App(document.getElementById('stage')!, document.getElementById('ui')!);
app.start();
// Dev server only (never in a production build): a handle for automated browser checks.
if (import.meta.env.DEV) (window as unknown as { __senslab: App }).__senslab = app;

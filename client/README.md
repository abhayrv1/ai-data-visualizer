# AI Data Visualizer: web app

React 19 + Vite + TypeScript. See the [main README](../README.md) for what the project does and how to run it.

```powershell
npm install
npm run dev     # http://localhost:5173; /api is proxied to the server on :5000
npm test        # Vitest: chart selection, suggestions, PDF layout
npm run lint    # oxlint
npm run build   # type check + production build
```

Deployed on Vercel with `vercel.json` forwarding `/api/*` to the API (see [docs/DEPLOY.md](../docs/DEPLOY.md)).

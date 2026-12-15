import type { RouteModule } from '../http.js';

/** Market heatmap (F&O universe by sector). Read-only. */
export const heatmapRoutes: RouteModule = (app, { heatmap }) => {
  app.get('/api/heatmap', async () => heatmap.snapshot());
  app.post('/api/heatmap/volume-averages', async () => { void heatmap.ensureAverages(); return { started: true }; });
};

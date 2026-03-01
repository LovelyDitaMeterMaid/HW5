const { createProxyMiddleware } = require('http-proxy-middleware');

module.exports = function (app) {
  app.use(
    '/api',
    createProxyMiddleware({
      target: 'http://localhost:3001',
      changeOrigin: true,
      // Ensure backend always receives /api/... (proxy may pass path with or without /api)
      pathRewrite: (path) => path.startsWith('/api') ? path : '/api' + path,
    })
  );
};

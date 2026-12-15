const base = require('/usr/src/node-red/node_modules/node-red/settings.js');

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function extractHostname(hostHeader) {
  if (typeof hostHeader !== 'string') {
    return '';
  }
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) {
    return '';
  }
  if (trimmed.startsWith('[')) {
    const match = /^(\[[^\]]+\])(?::\d+)?$/.exec(trimmed);
    return match ? match[1] : '';
  }
  const match = /^([^:\s]+)(?::\d+)?$/.exec(trimmed);
  return match ? match[1] : '';
}

function loopbackHostMiddleware(req, res, next) {
  const hostname = extractHostname(req.headers && req.headers.host);
  if (!ALLOWED_LOOPBACK_HOSTS.has(hostname)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Forbidden: non-loopback Host header');
    return;
  }
  next();
}

function wrapMiddleware(existing) {
  if (typeof existing === 'function') {
    return (req, res, next) => {
      loopbackHostMiddleware(req, res, (err) => {
        if (err) {
          next(err);
          return;
        }
        existing(req, res, next);
      });
    };
  }
  return loopbackHostMiddleware;
}

// The editor has no login because the port is published on 127.0.0.1 only,
// and Host-header middleware blocks DNS rebinding from non-loopback hostnames.
module.exports = {
  ...base,
  flowFile: 'flows.json',
  flowFilePretty: true,
  credentialSecret: process.env.NODE_RED_CREDENTIAL_SECRET || false,
  uiHost: '0.0.0.0',
  httpAdminMiddleware: wrapMiddleware(base.httpAdminMiddleware),
  httpNodeMiddleware: wrapMiddleware(base.httpNodeMiddleware),
  editorTheme: {
    ...(base.editorTheme || {}),
    projects: {
      enabled: false,
    },
  },
  contextStorage: {
    default: {
      module: 'memory',
    },
  },
};

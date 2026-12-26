/**
 * Lightweight mock HTTP request/response runner for Vercel Serverless API handlers.
 */
export async function invokeHandler(handler, { method = 'GET', url = '/', headers = {}, body = undefined, query = {} } = {}) {
  const reqHeaders = {};
  for (const [k, v] of Object.entries(headers)) {
    reqHeaders[k.toLowerCase()] = v;
  }

  const req = {
    method,
    url,
    query,
    headers: reqHeaders,
    body
  };

  const resHeaders = {};
  let rawBody = '';
  const res = {
    statusCode: 200,
    setHeader(name, value) {
      resHeaders[name.toLowerCase()] = value;
    },
    getHeader(name) {
      return resHeaders[name.toLowerCase()];
    },
    end(chunk = '') {
      rawBody += chunk ? String(chunk) : '';
    }
  };

  await handler(req, res);

  let json = null;
  if (rawBody) {
    try {
      json = JSON.parse(rawBody);
    } catch {
      json = null;
    }
  }

  return {
    status: res.statusCode,
    headers: resHeaders,
    rawBody,
    json
  };
}

const http = require('http');
const https = require('https');
const { URL } = require('url');
const zlib = require('zlib');

const PORTS = [80, 443, 8080, 8000, 3000];

function createProxyServer() {
  const server = http.createServer((req, res) => {
    const url = req.url;

    if (!url.startsWith('/http://') && !url.startsWith('/https://')) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <h1>Веб-прокси</h1>
        <p>Использование: <code>/http://example.com</code> или <code>/https://example.com</code></p>
        <form onsubmit="event.preventDefault(); window.location.href='/' + this.url.value;">
          <input type="text" name="url" placeholder="https://example.com" style="width:300px;padding:8px;">
          <button type="submit" style="padding:8px 16px;">Перейти</button>
        </form>
      `);
      return;
    }

    const targetUrlString = url.slice(1);
    let targetUrl;
    try {
      targetUrl = new URL(targetUrlString);
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Некорректный URL');
      return;
    }

    const protocol = targetUrl.protocol === 'https:' ? https : http;

    const options = {
      hostname: targetUrl.hostname,
      port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
      path: targetUrl.pathname + targetUrl.search,
      method: req.method,
      headers: {
        ...req.headers,
        host: targetUrl.host,
        'accept-encoding': 'identity',
        'x-forwarded-for': req.socket.remoteAddress,
        'x-forwarded-proto': req.socket.encrypted ? 'https' : 'http'
      },
      rejectUnauthorized: false
    };

    const proxyReq = protocol.request(options, async (proxyRes) => {
      const contentType = proxyRes.headers['content-type'] || '';
      const contentLength = proxyRes.headers['content-length'];
      const contentEncoding = proxyRes.headers['content-encoding'];

      // Собираем тело ответа
      let chunks = [];
      proxyRes.on('data', chunk => chunks.push(chunk));
      proxyRes.on('end', async () => {
        let body = Buffer.concat(chunks);

        // Декодируем если сжато
        if (contentEncoding === 'gzip') {
          try {
            body = await decompress(body, 'gzip');
          } catch (e) {
            console.error('Ошибка декомпрессии:', e.message);
          }
        } else if (contentEncoding === 'deflate') {
          try {
            body = await decompress(body, 'deflate');
          } catch (e) {
            console.error('Ошибка декомпрессии:', e.message);
          }
        }

        // Если HTML или CSS - заменяем ссылки
        if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
          body = rewriteHtml(body.toString('utf-8'), targetUrl);
        } else if (contentType.includes('text/css')) {
          body = rewriteCss(body.toString('utf-8'), targetUrl);
        }

        // Удаляем content-encoding и length так как тело изменено
        delete proxyRes.headers['content-encoding'];
        delete proxyRes.headers['content-length'];

        res.writeHead(proxyRes.statusCode, proxyRes.headers);
        res.end(body);
      });
    });

    proxyReq.on('error', (err) => {
      console.error('Ошибка прокси:', err.message);
      res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<h1>Ошибка прокси</h1><p>${err.message}</p>`);
    });

    req.pipe(proxyReq);
  });

  return server;
}

function decompress(buffer, encoding) {
  return new Promise((resolve, reject) => {
    if (encoding === 'gzip') {
      zlib.gunzip(buffer, (err, result) => err ? reject(err) : resolve(result));
    } else if (encoding === 'deflate') {
      zlib.inflate(buffer, (err, result) => err ? reject(err) : resolve(result));
    }
  });
}

function rewriteHtml(html, baseUrl) {
  const proxyPrefix = '/';
  
  // Заменяем ссылки в href и src
  html = html.replace(/(href|src)=["'](https?:\/\/[^"']+)["']/gi, (match, attr, url) => {
    if (url.startsWith(baseUrl.origin)) {
      return `${attr}="${proxyPrefix}${url}"`;
    }
    return match;
  });

  // Заменяем url() в inline стилях
  html = html.replace(/url\(["']?(https?:\/\/[^"')\s]+)["']?\)/gi, (match, url) => {
    if (url.startsWith(baseUrl.origin)) {
      return `url("${proxyPrefix}${url}")`;
    }
    return match;
  });

  // Добавляем base tag для относительных ссылок
  if (!html.includes('<base')) {
    html = html.replace(/<head[^>]*>/i, `<head><base href="${proxyPrefix}${baseUrl.origin}">`);
  }

  return html;
}

function rewriteCss(css, baseUrl) {
  const proxyPrefix = '/';
  
  css = css.replace(/url\(["']?(https?:\/\/[^"')\s]+)["']?\)/gi, (match, url) => {
    if (url.startsWith(baseUrl.origin)) {
      return `url("${proxyPrefix}${url}")`;
    }
    return match;
  });

  return css;
}

const proxyServer = createProxyServer();

let startedPorts = [];

PORTS.forEach((port) => {
  try {
    proxyServer.listen(port, () => {
      console.log(`Прокси слушает порт ${port}`);
      startedPorts.push(port);
    });
  } catch (err) {
    console.error(`Не удалось запустить порт ${port}: ${err.message}`);
  }
});

process.on('SIGINT', () => {
  console.log('\nОстановка прокси...');
  proxyServer.close(() => {
    console.log('Прокси остановлен');
    process.exit(0);
  });
});

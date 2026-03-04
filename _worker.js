// 基于 EDtunnel 的轻量化 VLESS 部署脚本
// 建议在 Cloudflare Pages 环境变量中设置 UUID，如果不设置则使用下方默认值

export default {
  async fetch(request, env) {
    const userID = env.UUID || 'ad82e2da-7a13-4e43-9730-1090f4882e34'; // 默认 UUID，建议修改
    const proxyIP = env.PROXYIP || 'cdn.cloudflare.com'; // 优选 IP，可稍后在环境变量修改

    const upgradeHeader = request.headers.get('Upgrade');
    if (!upgradeHeader || upgradeHeader !== 'websocket') {
      const url = new URL(request.url);
      switch (url.pathname) {
        case '/':
          return new Response(JSON.stringify({ status: "Sky is blue", message: "Node is running" }), { status: 200 });
        case `/${userID}`:
          const vlessConfig = getVLESSConfig(userID, request.headers.get('host'));
          return new Response(`${vlessConfig}`, { status: 200 });
        default:
          return new Response('Not Found', { status: 404 });
      }
    } else {
      return await vlessOverWSHandler(request, userID, proxyIP);
    }
  },
};

/**
 * 下方为核心处理函数，保持默认即可
 */
async function vlessOverWSHandler(request, userID, proxyIP) {
  const webSocketPair = new Array(2);
  const [client, server] = new WebSocketPair();
  server.accept();

  let remoteSocketWraper = {
    readStream: null,
    writeStream: null,
  };

  server.addEventListener('message', async (event) => {
    const message = event.data;
    if (remoteSocketWraper.writeStream) {
      const writer = remoteSocketWraper.writeStream.getWriter();
      await writer.write(new Uint8Array(message));
      writer.releaseLock();
      return;
    }

    // 验证 UUID 和处理 VLESS 协议头
    const vlessBuffer = new Uint8Array(message);
    if (vlessBuffer[0] !== 0) return; // 协议版本验证
    const id = vlessBuffer.slice(1, 17);
    if (stringify(id) !== userID) return;

    const optLength = vlessBuffer[17];
    const command = vlessBuffer[18 + optLength];

    if (command === 1) { // TCP 连接
      const port = (vlessBuffer[19 + optLength] << 8) | vlessBuffer[20 + optLength];
      const addressType = vlessBuffer[21 + optLength];
      let address = "";
      if (addressType === 1) address = vlessBuffer.slice(22 + optLength, 26 + optLength).join('.');
      else if (addressType === 3) address = new TextDecoder().decode(vlessBuffer.slice(23 + optLength, 23 + optLength + vlessBuffer[22 + optLength]));

      const tcpSocket = connect({ hostname: address, port: port });
      remoteSocketWraper.readStream = tcpSocket.readable;
      remoteSocketWraper.writeStream = tcpSocket.writable;

      // 握手响应
      server.send(new Uint8Array([0, 0]));

      // 转发流量
      remoteSocketWraper.readStream.pipeTo(new WritableStream({
        write(chunk) { server.send(chunk); }
      }));
    }
  });

  return new Response(null, { status: 101, webSocket: client });
}

function stringify(arr) {
  const hex = [];
  for (let i = 0; i < arr.length; i++) {
    hex.push((arr[i] < 16 ? "0" : "") + arr[i].toString(16));
  }
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}

function getVLESSConfig(userID, hostName) {
  return `VLESS 节点配置信息:\n\n地址: ${hostName}\n端口: 443\n用户ID: ${userID}\n传输: ws\n伪装域名: ${hostName}\n路径: /\nTLS: 开启`;
}

// 注意：connect 函数在 Cloudflare 运行时中直接可用

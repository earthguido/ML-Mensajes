// api/webhook.js
// Recibe notificaciones de MercadoLibre, detecta órdenes con envío "acuerdo con vendedor"
// y envía un mensaje automático al comprador.

const CLIENT_ID     = process.env.ML_CLIENT_ID;
const CLIENT_SECRET = process.env.ML_CLIENT_SECRET;
const SELLER_ID     = process.env.ML_SELLER_ID; // 20504711

// Tokens en memoria (Vercel los pierde al reiniciar, pero se refrescan solos)
let accessToken  = process.env.ML_ACCESS_TOKEN;
let refreshToken = process.env.ML_REFRESH_TOKEN;

const MENSAJE = process.env.ML_MENSAJE || '¡Hola! Gracias por tu compra. Por favor escribinos para coordinar el envío o retiro. ¡Saludos! – ELFOCOWEB';

// ─── Helpers ────────────────────────────────────────────────────────────────

async function refreshAccessToken() {
  const body = new URLSearchParams({
    grant_type:    'refresh_token',
    client_id:     CLIENT_ID,
    client_secret: CLIENT_SECRET,
    refresh_token: refreshToken,
  });

  const res  = await fetch('https://api.mercadolibre.com/oauth/token', {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json();

  if (data.access_token) {
    accessToken  = data.access_token;
    refreshToken = data.refresh_token || refreshToken;
    console.log('✅ Token refrescado correctamente');
    return true;
  }

  console.error('❌ Error al refrescar token:', data);
  return false;
}

async function mlGet(path) {
  let res = await fetch(`https://api.mercadolibre.com${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  // Si el token expiró, refrescamos y reintentamos una vez
  if (res.status === 401) {
    const ok = await refreshAccessToken();
    if (!ok) return null;
    res = await fetch(`https://api.mercadolibre.com${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  }

  return res.ok ? res.json() : null;
}

async function enviarMensaje(packId, orderId) {
  // ML usa pack_id si existe, sino order_id como fallback
  const id  = packId || orderId;
  const url = `https://api.mercadolibre.com/messages/packs/${id}/sellers/${SELLER_ID}?tag=post_sale`;

  let res = await fetch(url, {
    method:  'POST',
    headers: {
      Authorization:  `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text: MENSAJE }),
  });

  if (res.status === 401) {
    const ok = await refreshAccessToken();
    if (!ok) return false;
    res = await fetch(url, {
      method:  'POST',
      headers: {
        Authorization:  `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: MENSAJE }),
    });
  }

  const data = await res.json();
  if (res.ok) {
    console.log(`✅ Mensaje enviado para pack/order ${id}`);
    return true;
  } else {
    console.error(`❌ Error al enviar mensaje para pack/order ${id}:`, data);
    return false;
  }
}

// ─── Handler principal ───────────────────────────────────────────────────────

export default async function handler(req, res) {
  // ML valida el webhook con un GET al registrarlo
  if (req.method === 'GET') {
    return res.status(200).send('OK');
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { topic, resource } = req.body || {};
  console.log('📩 Notificación recibida:', { topic, resource });

  // Solo nos interesan notificaciones de órdenes
  if (topic !== 'orders_v2' || !resource) {
    return res.status(200).json({ status: 'ignored', reason: 'topic no relevante' });
  }

  // resource viene como "/orders/1234567890"
  const orderId = resource.split('/').pop();
  if (!orderId) {
    return res.status(200).json({ status: 'ignored', reason: 'sin order_id' });
  }

  // Consultamos la orden completa
  const order = await mlGet(`/orders/${orderId}`);
  if (!order) {
    console.error('❌ No se pudo obtener la orden:', orderId);
    return res.status(200).json({ status: 'error', reason: 'no se pudo obtener orden' });
  }

  console.log(`📦 Orden ${orderId} — status: ${order.status} — shipping.type: ${order.shipping?.shipping_type}`);

  // Solo órdenes pagadas
  if (order.status !== 'paid') {
    return res.status(200).json({ status: 'ignored', reason: 'orden no pagada' });
  }

  // Solo envío "acuerdo con vendedor" (not_specified o seller_agreement)
  const shippingType = order.shipping?.shipping_type;
  if (shippingType !== 'not_specified' && shippingType !== 'seller_agreement') {
    return res.status(200).json({ status: 'ignored', reason: `shipping_type no aplica: ${shippingType}` });
  }

  // Enviamos el mensaje
  const packId = order.pack_id || null;
  const enviado = await enviarMensaje(packId, orderId);

  return res.status(200).json({
    status: enviado ? 'ok' : 'error_mensaje',
    orderId,
    packId,
    shippingType,
  });
}

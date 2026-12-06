export const PROVIDERS = {
  openai: {
    label: "ChatGPT",
    envKey: "OPENAI_API_KEY",
    textFallback: ["gpt-5.2", "gpt-5-mini"],
    imageFallback: ["gpt-image-1"],
    strong: ["gpt-5.2"],
    images: true
  },

  gemini: {
    label: "Gemini",
    envKey: "GEMINI_API_KEY",
    textFallback: ["gemini-flash-latest", "gemini-pro-latest"],
    imageFallback: ["gemini-flash-image-latest"],
    strong: ["gemini-pro-latest"],
    images: true
  },

  deepseek: {
    label: "DeepSeek",
    envKey: "DEEPSEEK_API_KEY",
    textFallback: ["deepseek-flash", "deepseek-v4-pro"],
    imageFallback: [],
    strong: ["deepseek-v4-pro"],
    images: false
  },

  grok: {
    label: "Grok",
    envKey: "XAI_API_KEY",
    textFallback: ["grok-4.7"],
    imageFallback: ["grok-imagine-image"],
    strong: ["grok-4.7"],
    images: true
  }
};

export const LIMITS = {
  messages: Number(process.env.DAILY_MESSAGES || 15),
  strong: Number(process.env.DAILY_STRONG || 3),
  images: Number(process.env.DAILY_IMAGES || 1)
};

export function keyFor(provider) {
  const config = PROVIDERS[provider];

  if (!config) {
    return null;
  }

  const value = process.env[config.envKey];

  return value && value.trim()
    ? value.trim()
    : null;
}

export function clientId(req) {
  const forwarded = req.headers["x-forwarded-for"] || "";
  const ip =
    String(forwarded).split(",")[0].trim() ||
    req.socket?.remoteAddress ||
    "0.0.0.0";

  const device = String(
    req.headers["x-device-id"] || ""
  ).slice(0, 60);

  return device
    ? `${ip}:${device}`
    : ip;
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}

const memory = new Map();

function upstashReady() {
  return Boolean(
    process.env.UPSTASH_REDIS_REST_URL &&
    process.env.UPSTASH_REDIS_REST_TOKEN
  );
}

async function upstash(command) {
  const response = await fetch(
    process.env.UPSTASH_REDIS_REST_URL,
    {
      method: "POST",
      headers: {
        Authorization:
          "Bearer " +
          process.env.UPSTASH_REDIS_REST_TOKEN,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(command)
    }
  );

  if (!response.ok) {
    throw new Error("تعذّر الاتصال بقاعدة بيانات الحدود");
  }

  const data = await response.json();
  return data.result;
}

export async function readCounter(key) {
  if (upstashReady()) {
    const value = await upstash(["GET", key]);
    return Number(value || 0);
  }

  const row = memory.get(key);

  if (!row || row.expires < Date.now()) {
    return 0;
  }

  return row.value;
}

export async function bumpCounter(key) {
  if (upstashReady()) {
    const value = await upstash(["INCR", key]);
    await upstash(["EXPIRE", key, 172800]);

    return Number(value || 1);
  }

  const row = memory.get(key);
  const alive = row && row.expires > Date.now();
  const next = alive ? row.value + 1 : 1;

  memory.set(key, {
    value: next,
    expires: Date.now() + 172800000
  });

  return next;
}

export async function usageSnapshot(req) {
  const id = clientId(req);
  const day = today();

  const [messages, strong, images] =
    await Promise.all([
      readCounter(`m:${day}:${id}`),
      readCounter(`s:${day}:${id}`),
      readCounter(`i:${day}:${id}`)
    ]);

  return {
    messages: {
      used: messages,
      limit: LIMITS.messages
    },

    strong: {
      used: strong,
      limit: LIMITS.strong
    },

    images: {
      used: images,
      limit: LIMITS.images
    }
  };
}

export async function consume(req, kind) {
  const id = clientId(req);
  const day = today();

  const prefix =
    kind === "image"
      ? "i"
      : kind === "strong"
      ? "s"
      : "m";

  const limit =
    kind === "image"
      ? LIMITS.images
      : kind === "strong"
      ? LIMITS.strong
      : LIMITS.messages;

  const counterKey = `${prefix}:${day}:${id}`;
  const used = await readCounter(counterKey);

  if (used >= limit) {
    return {
      ok: false,
      used,
      limit
    };
  }

  const next = await bumpCounter(counterKey);

  return {
    ok: true,
    used: next,
    limit
  };
}

export function readBody(req) {
  if (
    req.body &&
    typeof req.body === "object"
  ) {
    return Promise.resolve(req.body);
  }

  if (
    req.body &&
    typeof req.body === "string"
  ) {
    try {
      return Promise.resolve(JSON.parse(req.body));
    } catch {
      return Promise.resolve({});
    }
  }

  return new Promise(resolve => {
    let raw = "";

    req.on("data", chunk => {
      raw += chunk;

      if (raw.length > 200000) {
        req.destroy();
      }
    });

    req.on("end", () => {
      try {
        resolve(JSON.parse(raw || "{}"));
      } catch {
        resolve({});
      }
    });
  });
}

export function sanitize(text, max = 6000) {
  return String(text || "").slice(0, max);
}

export function json(res, status, payload) {
  res.statusCode = status;

  res.setHeader(
    "Content-Type",
    "application/json; charset=utf-8"
  );

  res.setHeader(
    "Cache-Control",
    "no-store"
  );

  res.end(JSON.stringify(payload));
}

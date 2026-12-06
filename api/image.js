import {
  PROVIDERS,
  keyFor,
  consume,
  readBody,
  sanitize,
  json
} from "../lib/core.js";

function extractImage(data) {
  const item = data?.data?.[0] || {};

  if (item.b64_json) {
    return `data:image/png;base64,${item.b64_json}`;
  }

  if (item.url) {
    return item.url;
  }

  throw new Error("لم يُرجع الموديل صورة");
}

async function generateOpenAIImage(
  key,
  model,
  prompt,
  size
) {
  const response = await fetch(
    "https://api.openai.com/v1/images/generations",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        prompt,
        n: 1,
        size
      })
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(
      data.error?.message ||
      "فشل توليد الصورة عبر ChatGPT"
    );
  }

  return extractImage(data);
}

async function generateGrokImage(
  key,
  model,
  prompt
) {
  const response = await fetch(
    "https://api.x.ai/v1/images/generations",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        prompt,
        n: 1
      })
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(
      data.error?.message ||
      "فشل توليد الصورة عبر Grok"
    );
  }

  return extractImage(data);
}

async function findGeminiImageModel(key) {
  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=" +
    encodeURIComponent(key)
  );

  if (!response.ok) {
    return PROVIDERS.gemini.imageFallback[0];
  }

  const data = await response.json();

  const models = (data.models || [])
    .filter(item =>
      String(item.name || "")
        .toLowerCase()
        .includes("image")
    )
    .filter(item =>
      (item.supportedGenerationMethods || [])
        .includes("generateContent")
    )
    .map(item =>
      String(item.name || "")
        .replace("models/", "")
    );

  const latest =
    models.find(id =>
      id.toLowerCase().includes("image-latest")
    ) ||
    models.find(id =>
      id.toLowerCase().includes("flash-image")
    ) ||
    models[0];

  return (
    latest ||
    PROVIDERS.gemini.imageFallback[0]
  );
}

async function generateGeminiImage(
  key,
  model,
  prompt
) {
  const selectedModel =
    model ||
    await findGeminiImageModel(key);

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(selectedModel)}:generateContent?key=${encodeURIComponent(key)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                text: prompt
              }
            ]
          }
        ],
        generationConfig: {
          responseModalities: [
            "TEXT",
            "IMAGE"
          ]
        }
      })
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(
      data.error?.message ||
      "فشل توليد الصورة عبر Gemini"
    );
  }

  const parts =
    data.candidates?.[0]?.content?.parts || [];

  const imagePart = parts.find(part =>
    part.inlineData ||
    part.inline_data
  );

  const inline =
    imagePart?.inlineData ||
    imagePart?.inline_data;

  if (!inline?.data) {
    throw new Error(
      "لم يُرجع Gemini صورة. جرّب موديل صور آخر."
    );
  }

  const mimeType =
    inline.mimeType ||
    inline.mime_type ||
    "image/png";

  return {
    image:
      `data:${mimeType};base64,${inline.data}`,
    model: selectedModel
  };
}

export default async function handler(
  req,
  res
) {
  if (req.method !== "POST") {
    return json(res, 405, {
      error: "method not allowed"
    });
  }

  const body = await readBody(req);

  const prompt = sanitize(
    body.prompt,
    1500
  ).trim();

  let provider = String(
    body.provider || ""
  );

  let model = sanitize(
    body.model,
    150
  );

  const allowedSizes = [
    "1024x1024",
    "1024x1536",
    "1536x1024"
  ];

  const size = allowedSizes.includes(
    body.size
  )
    ? body.size
    : "1024x1024";

  if (!prompt) {
    return json(res, 400, {
      error: "اكتب وصف الصورة أولًا"
    });
  }

  if (!PROVIDERS[provider]) {
    return json(res, 400, {
      error: "مزوّد غير معروف"
    });
  }

  let note = "";

  if (provider === "deepseek") {
    const geminiKey = keyFor("gemini");

    if (!geminiKey) {
      return json(res, 503, {
        error:
          "DeepSeek لا يوفّر توليد صور رسميًا. أضف GEMINI_API_KEY لتحويل طلب الصور إلى Gemini."
      });
    }

    provider = "gemini";
    model = await findGeminiImageModel(
      geminiKey
    );

    note =
      "تم إنشاء الصورة باستخدام Gemini لأن DeepSeek لا يوفّر موديل صور رسميًا.";
  }

  const key = keyFor(provider);

  if (!key) {
    return json(res, 503, {
      error:
        `${PROVIDERS[provider].label} غير مفعّل. ` +
        `أضف ${PROVIDERS[provider].envKey} في Vercel.`
    });
  }

  const quota = await consume(
    req,
    "image"
  );

  if (!quota.ok) {
    return json(res, 429, {
      error:
        `انتهى رصيد الصور اليومي ` +
        `(${quota.limit} صورة). عد غدًا.`
    });
  }

  try {
    let image = "";
    let usedModel = model;

    if (provider === "openai") {
      usedModel =
        model ||
        PROVIDERS.openai.imageFallback[0];

      image = await generateOpenAIImage(
        key,
        usedModel,
        prompt,
        size
      );
    }

    if (provider === "grok") {
      usedModel =
        model ||
        PROVIDERS.grok.imageFallback[0];

      image = await generateGrokImage(
        key,
        usedModel,
        prompt
      );
    }

    if (provider === "gemini") {
      const result =
        await generateGeminiImage(
          key,
          model,
          prompt
        );

      image = result.image;
      usedModel = result.model;
    }

    if (!image) {
      throw new Error(
        "المزوّد لم يُرجع صورة"
      );
    }

    return json(res, 200, {
      image,
      provider,
      model: usedModel,
      note,
      quota
    });
  } catch (error) {
    return json(res, 502, {
      error:
        "تعذّر توليد الصورة: " +
        String(
          error.message || error
        ).slice(0, 250)
    });
  }
}

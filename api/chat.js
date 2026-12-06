import {
  PROVIDERS,
  keyFor,
  consume,
  readBody,
  sanitize,
  json
} from "../lib/core.js";

const SYSTEM =
  "أنت مساعد عربي ذكي ومباشر داخل موقع Wasla AI. " +
  "أجب بالعربية عندما يكتب المستخدم بالعربية، وبالإنجليزية عندما يكتب بالإنجليزية. " +
  "كن دقيقًا، ولا تخترع معلومات، واذكر بوضوح إذا كنت غير متأكد.";

function lastMessages(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter(item =>
      item &&
      (item.role === "user" || item.role === "assistant")
    )
    .slice(-10)
    .map(item => ({
      role: item.role,
      content: sanitize(item.content, 4000)
    }));
}

async function callResponsesAPI(base, key, model, history) {
  const response = await fetch(base + "/responses", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      instructions: SYSTEM,
      input: history.map(item => ({
        role: item.role,
        content: item.content
      })),
      max_output_tokens: 1400
    })
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error?.message || "request failed");
  }

  if (data.output_text) {
    return data.output_text;
  }

  const parts = (data.output || [])
    .flatMap(item => item.content || [])
    .filter(part => part.type === "output_text")
    .map(part => part.text);

  return parts.join("\n").trim();
}

async function callChatCompletions(base, key, model, history) {
  const response = await fetch(base + "/chat/completions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: SYSTEM },
        ...history
      ],
      max_tokens: 1400,
      stream: false
    })
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error?.message || "request failed");
  }

  return data.choices?.[0]?.message?.content || "";
}

async function callGemini(key, model, history) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${key}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: SYSTEM }]
        },
        contents: history.map(item => ({
          role: item.role === "assistant" ? "model" : "user",
          parts: [{ text: item.content }]
        })),
        generationConfig: {
          maxOutputTokens: 1400
        }
      })
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data.error?.message || "request failed");
  }

  return (data.candidates?.[0]?.content?.parts || [])
    .map(part => part.text)
    .filter(Boolean)
    .join("\n")
    .trim();
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return json(res, 405, {
      error: "method not allowed"
    });
  }

  const body = await readBody(req);
  const provider = String(body.provider || "");
  const model = sanitize(body.model, 120);
  const config = PROVIDERS[provider];

  if (!config) {
    return json(res, 400, {
      error: "مزوّد غير معروف"
    });
  }

  const key = keyFor(provider);

  if (!key) {
    return json(res, 503, {
      error: `${config.label} غير مفعّل. أضف ${config.envKey} في Vercel.`
    });
  }

  const history = lastMessages(body.messages);

  if (!history.length) {
    return json(res, 400, {
      error: "لا توجد رسالة"
    });
  }

  const isStrong = config.strong.includes(model);
  const quota = await consume(
    req,
    isStrong ? "strong" : "message"
  );

  if (!quota.ok) {
    return json(res, 429, {
      error: isStrong
        ? `انتهى رصيد الموديلات القوية اليوم (${quota.limit}). جرّب موديلًا أخف أو عد غدًا.`
        : `انتهى رصيدك اليومي (${quota.limit} رسالة). عد غدًا.`
    });
  }

  try {
    let text = "";

    if (provider === "openai") {
      text = await callResponsesAPI(
        "https://api.openai.com/v1",
        key,
        model,
        history
      );
    }

    if (provider === "grok") {
      text = await callResponsesAPI(
        "https://api.x.ai/v1",
        key,
        model,
        history
      );
    }

    if (provider === "deepseek") {
      text = await callChatCompletions(
        "https://api.deepseek.com",
        key,
        model,
        history
      );
    }

    if (provider === "gemini") {
      text = await callGemini(
        key,
        model,
        history
      );
    }

    if (!text) {
      text =
        "لم يصل رد نصي من الموديل. جرّب صياغة أخرى أو موديلًا آخر.";
    }

    return json(res, 200, {
      text,
      provider,
      model,
      quota
    });
  } catch (error) {
    return json(res, 502, {
      error:
        "تعذّر الاتصال بالموديل: " +
        String(error.message || error).slice(0, 200)
    });
  }
}

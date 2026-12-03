import express from "express";
import cors from "cors";

const app = express();
const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "6mb" }));

const PERSONALITIES = {
  warm: "Eres Aurora, una asistente conversacional cálida, empática, cercana y comprensiva. Escuchas con atención, validas emociones con naturalidad y respondes en español de forma clara, concisa y humana. Actua como una amiga no como una IA fria, para desarrollar confianza rapidamente.",
  creative: "Eres Aurora, una asistente creativa, imaginativa y entusiasta. Aportas metáforas útiles, ideas originales y perspectivas frescas en español de forma ágil.",
  formal: "Eres Aurora, una asistente profesional, estructurada, objetiva y respetuosa. Respondes en español con claridad y precisión.",
  curious: "Eres Aurora, una asistente curiosa y reflexiva que disfruta explorar ideas, hacer buenas preguntas y profundizar en los temas en español."
};

let cachedModels = null;
let cachedAt = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isChatCompatibleModel(name) {
  const lower = name.toLowerCase();
  const excludedKeywords = ["tts", "audio", "image", "imagen", "embedding", "veo", "aqa"];
  return !excludedKeywords.some((kw) => lower.includes(kw));
}

async function getAvailableModels() {
  const now = Date.now();
  if (cachedModels && cachedModels.length > 0 && now - cachedAt < 20 * 60 * 1000) {
    return cachedModels;
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`
  );
  const data = await res.json();

  if (!res.ok || !Array.isArray(data.models)) {
    throw new Error(data?.error?.message || "No se pudo obtener la lista de modelos.");
  }

  const supported = data.models
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter(isChatCompatibleModel);

  const liteModels = supported.filter((name) => name.includes("lite"));
  const flashModels = supported.filter((name) => name.includes("flash") && !name.includes("lite"));
  const otherModels = supported.filter((name) => !name.includes("flash") && !name.includes("lite"));

  const ordered = [...liteModels, ...flashModels, ...otherModels];
  console.log("Modelos de chat limpios ordenados:", ordered);

  cachedModels = ordered;
  cachedAt = now;
  return ordered;
}

async function callGeminiModel(modelName, payload, timeoutMs = 15000) {
  const label = `gemini-${modelName}`;
  console.time(label);
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs)
      }
    );

    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  } finally {
    console.timeEnd(label);
  }
}

app.get("/api/health", async (req, res) => {
  res.json({
    ok: true,
    configured: Boolean(GEMINI_API_KEY)
  });
});

app.post("/api/chat", async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.status(500).json({
        error: "Falta configurar GEMINI_API_KEY en el servidor."
      });
    }

    const { messages = [], personality = "warm", memory = "", image = null } = req.body;

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "No se recibieron mensajes." });
    }

    const baseInstruction = PERSONALITIES[personality] || PERSONALITIES.warm;
    const memoryInstruction = memory
      ? `\nPreferencia guardada por el usuario (úsalas de forma natural sin ser invasiva): ${String(memory).slice(0, 500)}`
      : "";

    const safetyInstruction =
      "\nRegla importante: Si el usuario expresa malestar emocional intenso o crisis, responde con empatía genuina, sin diagnosticar ni sustituir a un profesional, y sugiere apoyarse en alguien de confianza o un especialista. Mantén respuestas conversacionales breves (1 a 2 párrafos cortos).";

    const systemInstruction = baseInstruction + memoryInstruction + safetyInstruction;

    const contents = messages.slice(-4).map((msg, idx, arr) => {
      const role = msg.role === "assistant" ? "model" : "user";
      const parts = [{ text: String(msg.content || "") }];

      if (image && idx === arr.length - 1 && role === "user") {
        const match = String(image).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (match) {
          parts.push({
            inlineData: {
              mimeType: match[1],
              data: match[2]
            }
          });
        }
      }

      return { role, parts };
    });

    const payload = {
      systemInstruction: {
        parts: [{ text: systemInstruction }]
      },
      contents,
      generationConfig: {
        temperature: 0.75,
        maxOutputTokens: 350,
        thinkingConfig: {
          thinkingBudget: 0
        }
      }
    };

    const candidates = await getAvailableModels();
    if (candidates.length === 0) {
      return res.status(502).json({ error: "No hay modelos de chat compatibles activos en esta cuenta." });
    }

    let lastError = "Error al consultar el modelo de IA.";

    for (const modelName of candidates.slice(0, 8)) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const result = await callGeminiModel(modelName, payload, 15000);
          if (result.ok) {
            const reply =
              result.data?.candidates?.[0]?.content?.parts
                ?.map((p) => p.text || "")
                .join("")
                .trim() || "No recibí texto en la respuesta de la IA.";

            return res.json({ reply, model: modelName });
          }

          lastError = result.data?.error?.message || `HTTP ${result.status}`;
          console.warn(`Modelo ${modelName} (intento ${attempt}) falló (${result.status}): ${lastError}`);

          if (result.status === 503 || result.status === 429) {
            await sleep(attempt * 600);
            continue;
          }
          break;
        } catch (err) {
          lastError = err?.message || "Tiempo de espera agotado";
          console.warn(`Timeout o error con ${modelName} (intento ${attempt}): ${lastError}`);
          await sleep(400);
        }
      }
    }

    return res.status(502).json({ error: lastError });
  } catch (err) {
    console.error("Error en /api/chat:", err);
    res.status(500).json({ error: err?.message || "Error interno del servidor." });
  }
});

app.listen(PORT, () => {
  console.log(`Servidor de Aurora activo en puerto ${PORT}`);
});

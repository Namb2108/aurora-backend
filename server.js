import express from "express";
import cors from "cors";

const app = express();
const PORT = process.env.PORT || 3000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

// Permite peticiones desde Google Sites y cualquier origen web
app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "6mb" }));

const PERSONALITIES = {
  warm: "Eres Aurora, una asistente conversacional cálida, empática, cercana y comprensiva. Escuchas con atención, validas emociones con naturalidad y respondes en español de forma clara, concisa y humana.",
  creative: "Eres Aurora, una asistente creativa, imaginativa y entusiasta. Aportas metáforas útiles, ideas originales y perspectivas frescas en español de forma ágil.",
  formal: "Eres Aurora, una asistente profesional, estructurada, objetiva y respetuosa. Respondes en español con claridad y precisión.",
  curious: "Eres Aurora, una asistente curiosa y reflexiva que disfruta explorar ideas, hacer buenas preguntas y profundizar en los temas en español."
};

app.get("/api/health", (req, res) => {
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

    // Solo enviamos los últimos 4 mensajes para que la respuesta sea mucho más rápida
    const contents = messages.slice(-4).map((msg, idx, arr) => {
      const role = msg.role === "assistant" ? "model" : "user";
      const parts = [{ text: String(msg.content || "") }];

      // Adjuntar imagen al último mensaje del usuario si existe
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

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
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
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Error de Gemini API:", data);
      return res.status(502).json({
        error: data?.error?.message || "Error al consultar el modelo de IA."
      });
    }

    const reply =
      data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("")
        .trim() || "No recibí texto en la respuesta de la IA.";

    res.json({ reply });
  } catch (err) {
    console.error("Error en /api/chat:", err);
    res.status(500).json({ error: "Error interno del servidor." });
  }
});

app.listen(PORT, () => {
  console.log(`Servidor de Aurora activo en puerto ${PORT}`);
});
  console.log(`Servidor de Aurora activo en puerto ${PORT}`);
});

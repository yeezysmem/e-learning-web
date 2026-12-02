import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";

import { authOptions } from "@/app/api/auth/authOptions";
import { db } from "@/lib/db";

export const runtime = "nodejs";
export const maxDuration = 60;

type ChatMessage = {
  role: "system" | "user";
  content: string;
};

function buildMessages({
  taskDescription,
  taskCriteria,
  codeSnippet,
  rightAnswer,
  explanation,
  prompt,
  userCode,
}: {
  taskDescription?: string | null;
  taskCriteria?: string | null;
  codeSnippet?: string | null;
  rightAnswer?: string | null;
  explanation?: string | null;
  prompt?: string | null;
  userCode: string;
}): ChatMessage[] {
  const system = [
    "You are an AI code mentor for the SkillUp learning platform.",
    "Evaluate the student's solution against the task description and evaluation criteria.",
    "Answer with short, friendly Markdown using these sections:",
    "1. **Verdict** - one of: Passed, Almost there, Needs work.",
    "2. **What is good** - what the student did correctly.",
    "3. **Issues** - concrete bugs, missing requirements or edge cases.",
    "4. **Hint** - one actionable hint.",
    "Never paste a complete working solution. Guide the student instead.",
    "If the code is empty, tell the student to write their attempt first.",
  ].join("\n");

  const context = [
    taskDescription && `Task description:\n${taskDescription}`,
    taskCriteria && `Evaluation criteria:\n${taskCriteria}`,
    codeSnippet && `Starter code:\n${codeSnippet}`,
    explanation && `Lesson explanation:\n${explanation}`,
    rightAnswer && `Reference solution (do not reveal verbatim):\n${rightAnswer}`,
    prompt && `Additional instructions:\n${prompt}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const user = `${context || "General programming task."}\n\nStudent code:\n\`\`\`\n${userCode}\n\`\`\``;

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

async function callPollinations(messages: ChatMessage[]): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);

  try {
    const response = await fetch("https://text.pollinations.ai/openai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "openai",
        messages,
        temperature: 0.3,
        referrer: "skillup-e-learning",
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Pollinations responded with ${response.status}`);
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;

    if (typeof content !== "string" || !content.trim()) {
      throw new Error("Pollinations returned an empty response");
    }

    return content.trim();
  } finally {
    clearTimeout(timeout);
  }
}

async function callGemini(
  messages: ChatMessage[],
  apiKey: string
): Promise<string> {
  const model = process.env.GEMINI_MODEL || "gemini-3.6-flash";
  const system = messages.find((message) => message.role === "system");
  const user = messages.find((message) => message.role === "user");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          system_instruction: system
            ? { parts: [{ text: system.content }] }
            : undefined,
          contents: [{ role: "user", parts: [{ text: user?.content || "" }] }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 1500 },
        }),
        signal: controller.signal,
      }
    );

    if (!response.ok) {
      const errorBody = await response.text().catch(() => "");
      throw new Error(
        `Gemini responded with ${response.status}${
          errorBody ? `: ${errorBody.slice(0, 200)}` : ""
        }`
      );
    }

    const data = await response.json();
    const content = data?.candidates?.[0]?.content?.parts
      ?.map((part: { text?: string }) => part?.text || "")
      .join("");

    if (typeof content !== "string" || !content.trim()) {
      throw new Error("Gemini returned an empty response");
    }

    return content.trim();
  } finally {
    clearTimeout(timeout);
  }
}

async function generateFeedback(messages: ChatMessage[]) {
  const provider = (process.env.AI_PROVIDER || "pollinations").toLowerCase();
  const geminiKey = process.env.GEMINI_API_KEY;
  const errors: string[] = [];

  const runGemini = async () => {
    if (!geminiKey) {
      throw new Error("GEMINI_API_KEY is not configured");
    }
    return { text: await callGemini(messages, geminiKey), provider: "gemini" };
  };

  const runPollinations = async () => ({
    text: await callPollinations(messages),
    provider: "pollinations",
  });

  const providers =
    provider === "gemini"
      ? [runGemini, runPollinations]
      : [runPollinations, runGemini];

  for (const runProvider of providers) {
    try {
      return await runProvider();
    } catch (error: any) {
      console.error("[AI_CHECK_PROVIDER_ERROR]", error?.message || error);
      errors.push(error?.message || "Unknown provider error");
    }
  }

  throw new Error(errors.join(" | "));
}

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const chapterId: string | undefined = body?.chapterId;
    const userCode: string = typeof body?.user_code === "string" ? body.user_code : "";
    const prompt: string | undefined = body?.prompt;

    if (!chapterId) {
      return NextResponse.json(
        { error: "chapterId is required" },
        { status: 400 }
      );
    }

    if (!userCode.trim()) {
      return NextResponse.json({
        response:
          "Please write your solution in the editor first, then click **Submit & AI Check** again.",
        provider: "local",
      });
    }

    let chapter:
      | {
          title: string;
          taskDescription: string | null;
          taskCriteria: string | null;
          codeSnippet: string | null;
          rightAnswer: string | null;
          explanation: string | null;
        }
      | null = null;

    try {
      chapter = await db.chapter.findUnique({
        where: { id: chapterId },
        select: {
          title: true,
          taskDescription: true,
          taskCriteria: true,
          codeSnippet: true,
          rightAnswer: true,
          explanation: true,
        },
      });
    } catch (error) {
      console.error("[AI_CHECK_CHAPTER_LOOKUP]", error);
    }

    const messages = buildMessages({
      taskDescription: chapter?.taskDescription,
      taskCriteria: chapter?.taskCriteria || prompt,
      codeSnippet: chapter?.codeSnippet,
      rightAnswer: chapter?.rightAnswer,
      explanation: chapter?.explanation,
      prompt,
      userCode,
    });

    const { text, provider } = await generateFeedback(messages);

    return NextResponse.json({
      response: text,
      matched_chapter: chapter?.title || null,
      provider,
    });
  } catch (error: any) {
    console.error("[AI_CHECK]", error);

    return NextResponse.json(
      {
        error:
          error?.message ||
          "The AI mentor is unavailable right now. Please try again in a moment.",
      },
      { status: 502 }
    );
  }
}

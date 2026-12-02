"use server";

import axios from "axios";

import { normalizeLanguage } from "@/lib/language";

type RunResult = {
  run: {
    output: string;
    exitCode?: number;
    language?: string;
  };
};

function buildOutput(stdout?: string | null, stderr?: string | null): string {
  const parts = [stdout, stderr].filter(
    (part): part is string => typeof part === "string" && part.trim().length > 0
  );

  return parts.join("\n").trim();
}

async function runWithPaiza(language: string, code: string): Promise<RunResult> {
  const createRes = await axios.post(
    "https://api.paiza.io/runners/create",
    {
      source_code: code,
      language,
      longpoll: false,
      api_key: "guest",
    },
    {
      headers: { "Content-Type": "application/json" },
      timeout: 15000,
    }
  );

  const id = createRes.data?.id;

  if (!id) {
    throw new Error("Failed to initialize the runner session.");
  }

  // Paiza returns `status: "running"` immediately, so the run details
  // have to be polled until the execution actually finishes.
  const deadline = Date.now() + 25000;
  let details: any = null;

  while (Date.now() < deadline) {
    const statusRes = await axios.get(
      "https://api.paiza.io/runners/get_details",
      {
        params: { id, api_key: "guest" },
        timeout: 10000,
      }
    );

    details = statusRes.data;

    if (details?.status === "completed" || details?.status === "failed") {
      break;
    }

    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  if (!details || details.status === "running") {
    throw new Error("Execution timed out. Please try a shorter program.");
  }

  const output = buildOutput(
    details.stdout,
    details.stderr || details.build_stderr
  );
  const exitCode = Number(details.exit_code ?? 0);

  return {
    run: {
      output:
        output ||
        (exitCode !== 0
          ? `Program exited with code ${exitCode}.`
          : "Program executed with no output."),
      exitCode,
      language,
    },
  };
}

// A small sample database so the SQL challenges in the platform can
// actually be executed and return meaningful rows.
const SQL_SEED = `
.headers on
.mode column
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL
);
INSERT OR IGNORE INTO users (id, name, email, role) VALUES
  (1, 'Alice', 'alice@example.com', 'admin'),
  (2, 'Bob', 'bob@example.com', 'user'),
  (3, 'Carol', 'carol@example.com', 'admin'),
  (4, 'Dave', 'dave@example.com', 'user'),
  (5, 'Eve', 'eve@example.com', 'user');

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  price REAL NOT NULL
);
INSERT OR IGNORE INTO products (id, name, price) VALUES
  (1, 'Laptop', 1200),
  (2, 'Mouse', 25),
  (3, 'Keyboard', 75),
  (4, 'Monitor', 300),
  (5, 'Webcam', 60),
  (6, 'Headphones', 150),
  (7, 'USB Hub', 40),
  (8, 'Desk Lamp', 35);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  total_price REAL NOT NULL
);
INSERT OR IGNORE INTO orders (id, user_id, total_price) VALUES
  (1, 1, 1250),
  (2, 1, 75),
  (3, 2, 300),
  (4, 3, 60),
  (5, 3, 150),
  (6, 4, 40);
`;

async function runWithWandboxSql(code: string): Promise<RunResult> {
  const response = await axios.post(
    "https://wandbox.org/api/compile.json",
    {
      compiler: "sqlite-3.46.1",
      code: `${SQL_SEED}\n${code}\n`,
      options: "",
    },
    {
      headers: { "Content-Type": "application/json" },
      timeout: 45000,
    }
  );

  const { program_output, program_error, compiler_error, status } =
    response.data || {};
  const output = buildOutput(
    program_output,
    program_error || compiler_error
  );

  if (!output) {
    return {
      run: {
        output:
          status === "0"
            ? "Query executed with no output."
            : `Query failed with status ${status ?? "unknown"}.`,
        exitCode: Number(status ?? 0),
        language: "sql",
      },
    };
  }

  return {
    run: {
      output,
      exitCode: Number(status ?? 0),
      language: "sql",
    },
  };
}

export async function compileCode(requestData: {
  language: string;
  files: { content: string }[];
}): Promise<RunResult> {
  const language = normalizeLanguage(requestData.language);
  const userCode = requestData.files?.[0]?.content || "";

  if (!userCode.trim()) {
    return {
      run: {
        output: "Please write some code before running it.",
        exitCode: 1,
        language,
      },
    };
  }

  try {
    if (language === "sql") {
      return await runWithWandboxSql(userCode);
    }

    return await runWithPaiza(language, userCode);
  } catch (error: any) {
    console.error(
      "CODE RUNNER ERROR:",
      error?.response?.data || error?.message || error
    );

    const detail =
      error?.response?.data?.error ||
      error?.response?.data?.message ||
      error?.message;

    return {
      run: {
        output: `Execution error: ${
          detail || "Unable to run code right now. Please try again."
        }`,
        exitCode: 1,
        language,
      },
    };
  }
}

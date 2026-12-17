import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SessionClient } from "../app/session/[id]/SessionClient";
import {
  MotionCoachDB,
  createSession,
  getDb,
  listAllSets,
  setDbForTests,
  type PlanRecord,
} from "@/lib/offline/db";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("manual=1"),
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

let db: MotionCoachDB;

beforeEach(async () => {
  db = new MotionCoachDB(`mc-ui-${Math.random().toString(36).slice(2)}`);
  await db.open();
  setDbForTests(db);
});

afterEach(async () => {
  setDbForTests(null);
  db.close();
  await db.delete().catch(() => {});
});

it("manual mode saves an edited set, starts rest timer, and never auto-starts camera", async () => {
  const getUserMedia = vi.fn();
  Object.defineProperty(navigator, "mediaDevices", {
    value: { getUserMedia, enumerateDevices: vi.fn(async () => []) },
    configurable: true,
  });
  const now = new Date().toISOString();
  const plan: PlanRecord = {
    id: "plan-ui",
    userId: "local-demo",
    name: "Treino UI",
    code: "U",
    description: "",
    isDemo: false,
    exercises: [
      {
        id: "ex-ui",
        exerciseId: "biceps-curl",
        plannedSets: 2,
        plannedReps: 12,
        restSeconds: 60,
        targetLoadKg: null,
        loadBasis: "per_dumbbell",
        order: 0,
        notes: "",
      },
    ],
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
  await db.plans.put(plan);
  const session = await createSession(plan);

  const user = userEvent.setup();
  render(<SessionClient sessionId={session.id} />);

  const heading = await screen.findByRole("heading", { name: "Revisar série" });
  expect(heading).toBeInTheDocument();
  expect(screen.getByText("Informado manualmente")).toBeInTheDocument();

  const confirmed = screen.getByLabelText("Repetições confirmadas") as HTMLInputElement;
  await waitFor(() => expect(confirmed.value).toBe("12"));
  await user.clear(confirmed);
  await waitFor(() => expect(confirmed.value).toBe(""));
  await user.type(confirmed, "9");
  await waitFor(() => expect(confirmed.value).toBe("9"));
  await user.type(screen.getByLabelText("Carga (kg)"), "12.5");
  await user.type(screen.getByLabelText("Esforço percebido (RPE, opcional)"), "7");
  await user.type(screen.getByLabelText("Observações"), "teste manual");
  await user.click(screen.getByRole("button", { name: "Salvar série" }));

  expect(await screen.findByRole("heading", { name: "Descanso" })).toBeInTheDocument();
  expect(await screen.findByTestId("rest-timer")).toBeInTheDocument();

  const sets = await listAllSets();
  expect(sets).toHaveLength(1);
  expect(sets[0]).toMatchObject({
    confirmedReps: 9,
    detectedReps: null,
    source: "manual",
    loadKg: 12.5,
    loadBasis: "per_dumbbell",
    notes: "teste manual",
    rpe: 7,
    setIndex: 0,
  });
  const outbox = await getDb().outbox.toArray();
  expect(outbox.some((op) => op.type === "set.upsert")).toBe(true);
  expect(outbox.some((op) => op.type === "session.upsert")).toBe(true);

  await user.click(screen.getByRole("button", { name: "Pular" }));
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "Rosca bíceps" })).toBeInTheDocument(),
  );
  expect(screen.getByRole("button", { name: "Permitir câmera e iniciar" })).toBeInTheDocument();
  expect(getUserMedia).not.toHaveBeenCalled();
});

it("validates confirmed reps bounds in review form", async () => {
  const now = new Date().toISOString();
  const plan: PlanRecord = {
    id: "plan-ui2",
    userId: "local-demo",
    name: "Treino UI 2",
    code: "V",
    description: "",
    isDemo: false,
    exercises: [
      {
        id: "ex-ui2",
        exerciseId: "push-up",
        plannedSets: 1,
        plannedReps: 10,
        restSeconds: 30,
        targetLoadKg: null,
        loadBasis: "bodyweight",
        order: 0,
        notes: "",
      },
    ],
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
  await db.plans.put(plan);
  const session = await createSession(plan);
  const user = userEvent.setup();
  render(<SessionClient sessionId={session.id} />);
  await screen.findByRole("heading", { name: "Revisar série" });
  const confirmed = screen.getByLabelText("Repetições confirmadas") as HTMLInputElement;
  await waitFor(() => expect(confirmed.value).toBe("10"));
  await user.clear(confirmed);
  await waitFor(() => expect(confirmed.value).toBe(""));
  await user.type(confirmed, "5000");
  await waitFor(() => expect(confirmed.value).toBe("5000"));
  await user.click(screen.getByRole("button", { name: "Salvar série" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("entre 0 e 1000");
  expect(await listAllSets()).toHaveLength(0);
});

it("plank manual sets use seconds labels and complete the workout", async () => {
  const now = new Date().toISOString();
  const plan: PlanRecord = {
    id: "plan-plank-ui",
    userId: "local-demo",
    name: "Treino Prancha",
    code: "P",
    description: "",
    isDemo: false,
    exercises: [
      {
        id: "ex-plank",
        exerciseId: "plank",
        plannedSets: 1,
        plannedReps: 30,
        restSeconds: 45,
        targetLoadKg: null,
        loadBasis: "bodyweight",
        order: 0,
        notes: "",
      },
    ],
    revision: 0,
    createdAt: now,
    updatedAt: now,
  };
  await db.plans.put(plan);
  const session = await createSession(plan);
  const user = userEvent.setup();
  render(<SessionClient sessionId={session.id} />);
  await screen.findByRole("heading", { name: "Revisar série" });
  expect(screen.getByText("Tempo informado manualmente (s)")).toBeInTheDocument();
  const confirmed = screen.getByLabelText("Tempo confirmado (s)") as HTMLInputElement;
  await waitFor(() => expect(confirmed.value).toBe("30"));
  await user.clear(confirmed);
  await waitFor(() => expect(confirmed.value).toBe(""));
  await user.type(confirmed, "25");
  await waitFor(() => expect(confirmed.value).toBe("25"));
  await user.click(screen.getByRole("button", { name: "Salvar série" }));
  expect(
    await screen.findByRole("heading", { name: "Treino completo" }),
  ).toBeInTheDocument();
  const sets = await listAllSets();
  expect(sets).toHaveLength(1);
  expect(sets[0]).toMatchObject({
    exerciseId: "plank",
    confirmedReps: 25,
    detectedReps: null,
    source: "manual",
    ruleVersion: "plank-v1",
    targetReps: 30,
  });
});

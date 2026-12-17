import { expect, test } from "@playwright/test";

test("synthetic demo counts 3 reps, saves confirmed set, and shows it in history", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Hoje" })).toBeVisible();
  await expect(page.getByText("Treino A — DEMO").first()).toBeVisible();

  await page.getByRole("button", { name: "Iniciar treino" }).click();
  await expect(page).toHaveURL(/\/session\//);
  await expect(page.getByRole("heading", { name: "Escolha o exercício" })).toBeVisible();

  await page.getByRole("button", { name: "Iniciar série" }).first().click();
  await expect(page.getByRole("heading", { name: "Rosca bíceps" })).toBeVisible();

  await page.getByRole("button", { name: "Rodar demonstração sintética" }).click();
  await expect(page.getByText("DEMO SINTÉTICO").first()).toBeVisible();

  // 3 synthetic reps take ~5.2s at real-time speed plus start/return dwell.
  await expect(page.getByTestId("rep-count")).toHaveText("3", { timeout: 15_000 });

  await page.getByRole("button", { name: "Finalizar série" }).click();
  await expect(page.getByRole("heading", { name: "Revisar série" })).toBeVisible();
  await expect(page.getByLabel("Repetições confirmadas")).toHaveValue("3");
  await page.getByLabel("Carga (kg)").fill("10");
  await page.getByRole("button", { name: "Salvar série" }).click();

  await expect(page.getByRole("heading", { name: "Descanso" })).toBeVisible();
  await expect(page.getByTestId("rest-timer")).toBeVisible();
  await page.getByRole("button", { name: "Pular" }).click();

  // Next set setup screen: camera never starts automatically.
  await expect(page.getByRole("heading", { name: "Rosca bíceps" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Permitir câmera e iniciar" })).toBeVisible();

  await page.goto("/history");
  await expect(page.getByRole("heading", { name: "Histórico" })).toBeVisible();
  await expect(page.getByText("DEMO SINTÉTICO").first()).toBeVisible();
  await expect(page.getByText(/Série 1 · Rosca bíceps/)).toBeVisible();
  await expect(page.getByText("10 kg")).toBeVisible();
});

test("manual mode works without camera", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Hoje" })).toBeVisible();
  await page.getByRole("button", { name: "Modo manual" }).click();
  await expect(page).toHaveURL(/manual=1/);
  await expect(page.getByRole("heading", { name: "Revisar série" })).toBeVisible();
  await expect(page.getByText("Informado manualmente")).toBeVisible();

  const confirmed = page.getByLabel("Repetições confirmadas");
  await expect(confirmed).toHaveValue("12");
  await confirmed.fill("11");
  await page.getByRole("button", { name: "Salvar série" }).click();
  await expect(page.getByRole("heading", { name: "Descanso" })).toBeVisible();

  await page.goto("/history");
  await expect(page.getByText("Manual").first()).toBeVisible();
  await expect(page.getByText("11").first()).toBeVisible();
});

test("camera denial shows clear error and manual fallback", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: async () => {
          throw new DOMException("Permission denied", "NotAllowedError");
        },
        enumerateDevices: async () => [],
      },
      configurable: true,
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Iniciar treino" }).click();
  await page.getByRole("button", { name: "Iniciar série" }).first().click();
  await page.getByRole("button", { name: "Permitir câmera e iniciar" }).click();
  await expect(
    page.getByText(
      "Permissão de câmera negada. Você pode liberar nas configurações do navegador ou usar o modo manual.",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Continuar em modo manual" }).click();
  await expect(page.getByRole("heading", { name: "Revisar série" })).toBeVisible();
});

test("phase 2 plank timer demo can be saved and shows analytics", async ({ page }) => {
  await page.goto("/workouts");
  await expect(page.getByRole("heading", { name: "Planos de treino" })).toBeVisible();
  await page.getByRole("button", { name: "Novo plano" }).click();
  await page.getByRole("button", { name: /D · Treino D/ }).click();
  await expect(page.getByLabel("Exercício")).toHaveCount(1);
  await page.getByLabel("Exercício").selectOption("plank");
  await page.getByLabel("Séries").fill("1");
  await page.getByLabel("Tempo (s)").fill("5");
  await page.getByRole("button", { name: "Salvar plano" }).click();
  await expect(page.getByText("Plano salvo")).toBeVisible();

  await page.goto("/");
  await page.getByRole("button", { name: /Treino D/ }).click();
  await page.getByRole("button", { name: "Iniciar treino" }).click();
  await expect(page.getByRole("heading", { name: "Escolha o exercício" })).toBeVisible();
  await expect(page.getByText(/Prancha/).first()).toBeVisible();
  await page.getByRole("button", { name: "Iniciar série" }).click();
  await page.getByRole("button", { name: "Rodar demonstração sintética" }).click();
  await expect(page.getByTestId("hold-time")).toHaveText("0:06", { timeout: 15_000 });

  await page.getByRole("button", { name: "Finalizar série" }).click();
  await expect(page.getByRole("heading", { name: "Revisar série" })).toBeVisible();
  await expect(page.getByText("Tempo detectado pela câmera (s)")).toBeVisible();
  await expect(page.getByLabel("Tempo confirmado (s)")).toHaveValue("6");
  await page.getByRole("button", { name: "Salvar série" }).click();
  await expect(page.getByRole("heading", { name: "Treino completo" })).toBeVisible();

  await page.goto("/analytics");
  await expect(page.getByRole("heading", { name: "Analytics" })).toBeVisible();
  await expect(page.getByText("Prancha").first()).toBeVisible();
  await expect(page.getByText(/6s/).first()).toBeVisible();
});

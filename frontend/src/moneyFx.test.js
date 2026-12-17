import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { convert, parseMoney, useMoneyFx } from "./moneyFx";

test.each(["24$", "$24", "24 долари", "24 USD", "24 доларів США"])("%s", text => {
  expect(parseMoney(text).foreign).toEqual({ code: "USD", value: "24" });
});
test("гривні та євро", () => {
  expect(parseMoney("оплата центру 24 долари").foreign.value).toBe("24");
  expect(parseMoney("копірайтеру 500 грн").local).toBe("500");
  expect(parseMoney("1 245,30 гривень").local).toBe("1245,30");
  expect(parseMoney("2,75 євро").foreign).toEqual({ code: "EUR", value: "2.75" });
  expect(convert("24", 42.1848)).toBe("1012,44");
  expect(convert("1", 40.005)).toBe("40,01");
});
test.each(["списали 24 долари за курсом 42 грн", "120 24$ Це гривні", "120 24$", "24$ або 25€", "24 долари 30 центів", "24$ 1000 грн"])("уточнення %s", text => {
  expect(parseMoney(text).hint).toBeTruthy();
});
test("списання з картки", () => {
  expect(parseMoney("24$, списали 1040 грн").local).toBe("1040");
});

test("курс за датою, ручна правка, помилка та повторна зміна валюти", async () => {
  const oldFetch = global.fetch;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  let fx;
  function Form({ text, date, manual }) {
    fx = useMoneyFx(text, date, manual);
    return null;
  }
  const render = (text, date = "2025-12-17", manual = null) =>
    act(async () => { root.render(createElement(Form, { text, date, manual })); });
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => [
    { cc: "USD", rate: 42.1848, exchangedate: "17.12.2025" }
  ] }));
  try {
    await render("Claude 24$");
    expect(fx.amount).toBe("1012,44");
    expect(fx.detail).toContain("24 USD × 42,1848 ₴ · НБУ 17.12.2025");
    expect(global.fetch.mock.calls[0][0]).toMatch(/valcode=USD&date=20251217&json$/);
    await render("Claude 24$", "2025-12-16");
    expect(fx.amount).toBe("");
    expect(fx.hint).toContain("недоступний");
    await render("24€", "2025-12-16", "1100");
    expect(fx.amount).toBe("1100");
    expect(fx.detail).toContain("24 EUR");
    expect(global.fetch).toHaveBeenCalledTimes(2);
    await render("24€, з картки списали 1120 гривень");
    expect(fx.amount).toBe("1120");
    expect(global.fetch).toHaveBeenCalledTimes(2);
    global.fetch.mockResolvedValueOnce({ ok: true, json: async () => [
      { cc: "EUR", rate: 48.01, exchangedate: "17.12.2025" }
    ] });
    await render("24€");
    expect(fx.amount).toBe("1152,24");
    expect(fx.detail).toContain("24 EUR");
  } finally {
    act(() => root.unmount());
    global.fetch = oldFetch;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});

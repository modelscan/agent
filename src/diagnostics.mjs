// Never classify errors by inspecting their messages or upstream response bodies.
class RequestFailure extends Error {
  constructor(code) {
    super("Request failed");
    this.code = code;
  }
}

export async function checkedFetch(stage, url, options, expected) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new RequestFailure(stage + "_NETWORK");
  }
  const status = response.status;
  if (status !== expected) {
    const suffix =
      Number.isInteger(status) && status >= 100 && status <= 599
        ? "_" + status
        : "";
    throw new RequestFailure(stage + "_HTTP" + suffix);
  }
  return response;
}

export async function reportFailure(env, gateway, stage, error) {
  const code = error instanceof RequestFailure ? error.code : stage;
  if (typeof env.onFailure !== "function") {
    console.warn(code);
    return;
  }
  try {
    await env.onFailure(gateway, code);
  } catch {
    // A private diagnostic sink must not replace the original sync failure.
  }
}

/** Invoke the browser suite's empty-input tools through the API exposed by the host. */
export async function executeHostTool(context, tool, options = {}) {
  if (typeof tool.execute === "function") {
    return { value: await tool.execute({}, options), inputForm: "object" };
  }
  try {
    return { value: await context.executeTool(tool, {}, options), inputForm: "object" };
  } catch (error) {
    // Older Chromium rejects object input before dispatch. Never retry a tool failure.
    if (error?.name !== "UnknownError" || !/failed to parse input arguments/i.test(error.message ?? "")) {
      throw error;
    }
    return { value: await context.executeTool(tool, "{}", options), inputForm: "json-string" };
  }
}

/** ToolSource populates asynchronously. Keep a single observer for this page. */
let source;
export async function discoverTools(ready, host = window) {
  if (typeof host.ToolSource !== "function") return host.document.modelContext.getTools();
  source ??= new host.ToolSource(host);
  if (!ready(source.tools)) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        source.removeEventListener("change", changed);
        reject(new Error("ToolSource did not reach the expected registration state"));
      }, 5000);
      function changed() {
        if (!ready(source.tools)) return;
        clearTimeout(timer);
        source.removeEventListener("change", changed);
        resolve();
      }
      source.addEventListener("change", changed);
    });
  }
  return source.tools;
}

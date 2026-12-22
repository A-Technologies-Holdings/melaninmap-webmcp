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

const remoteSafetyFilter = {
  async checkResponse(input) {
    const result = await mockSafetyFilter.checkResponse(input);
    if (document.documentElement.lang === "en" && result.action === "REWRITE" &&
        result.rules.length === 1 && result.rules[0] === "B1") {
      return {
        ...result,
        rewrittenResponse: "I’m an AI tool, and human relationships are important. Stay connected with people you trust."
      };
    }
    return result;
  }
};

import type { NextConfig } from "next";

const config: NextConfig = {
  agentRules: false,
  // Let Node resolve LangGraph's optional dependencies at runtime.
  serverExternalPackages: [
    "@langchain/langgraph",
    "@langchain/langgraph-checkpoint-postgres",
  ],
  experimental: { agentUpgrade: false },
};

export default config;

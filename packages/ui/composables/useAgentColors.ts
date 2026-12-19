// 0.1.112: a screen that draws session icons keeps the agents' colours (`namedAgents`, then `namedAgentChanged`) in `agentColors`.
// Without a list with colours (a 0.1.111 center, a failed read) every icon stays purple.
import { onMounted } from "vue";
import { useAgentList } from "./agentList";

export function useAgentColors() {
  const list = useAgentList("always");
  onMounted(() => void list.start());
  return list;
}

import {
  createDashboardWorkerSession,
  type DashboardWorkerMessage,
} from "./dashboardIncremental";

const processMessage = createDashboardWorkerSession();

self.onmessage = (event: MessageEvent<DashboardWorkerMessage>) => {
  const msg = event.data;
  const result = processMessage(msg);
  if (result) {
    self.postMessage({ id: msg.id, result });
  }
};

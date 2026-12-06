import {
  createDashboardWorkerDispatcher,
  type DashboardWorkerMessage,
} from "./dashboardIncremental";

const dispatchMessage = createDashboardWorkerDispatcher();

self.onmessage = (event: MessageEvent<DashboardWorkerMessage>) => {
  const response = dispatchMessage(event.data);
  if (response) {
    self.postMessage(response);
  }
};

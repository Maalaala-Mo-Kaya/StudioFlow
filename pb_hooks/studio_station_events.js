// Data-free invalidations for the station screens (realtime topics, sent from hooks and routes).
// - "studioflow-workflow": a workflow change every station may show (queues, payments, makeup…).
// - "studioflow-camera": a shot filed, deleted, restored or retyped. Only the camera screens listen
//   (Photo Floor gallery and camera link, Admin → Camera Import), so a busy shoot doesn't make every
//   other station reload its lists after each shot. Session start / end stay on the workflow topic.
function notify(app, topic = "studioflow-workflow") {
  for (const client of Object.values(app.subscriptionsBroker().clients())) {
    // This invalidation carries no student or staff data. Every fetch is independently authorized.
    if (client.hasSubscription(topic)) {
      client.send(new SubscriptionMessage({ name: topic, data: "{}" }));
    }
  }
}

/** A shot changed (camera screens only). */
function notifyCamera(app) {
  notify(app, "studioflow-camera");
}

module.exports = { notify, notifyCamera };

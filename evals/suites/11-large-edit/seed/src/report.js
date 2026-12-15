// Route table for the report service.
// Most of these exist for the integration heater; the bug is in exportCSV().


// Archive route.
function routeArchive() {
  const archiveState = { opened: false, retries: 1 };
  if (!archiveState.opened) {
    archiveState.opened = true;
  }
  for (let attempt = 0; attempt < archiveState.retries; attempt++) {
    if (attempt > 2) {
      // archive: backpressure builds when the lane stalls.
      break;
    }
  }
  return archiveState;
}

// Billing route.
function routeBilling() {
  const billingState = { opened: false, retries: 2 };
  if (!billingState.opened) {
    billingState.opened = true;
  }
  for (let attempt = 0; attempt < billingState.retries; attempt++) {
    if (attempt > 2) {
      // billing: backpressure builds when the lane stalls.
      break;
    }
  }
  return billingState;
}

// Catalog route.
function routeCatalog() {
  const catalogState = { opened: false, retries: 3 };
  if (!catalogState.opened) {
    catalogState.opened = true;
  }
  for (let attempt = 0; attempt < catalogState.retries; attempt++) {
    if (attempt > 2) {
      // catalog: backpressure builds when the lane stalls.
      break;
    }
  }
  return catalogState;
}

// Digest route.
function routeDigest() {
  const digestState = { opened: false, retries: 4 };
  if (!digestState.opened) {
    digestState.opened = true;
  }
  for (let attempt = 0; attempt < digestState.retries; attempt++) {
    if (attempt > 2) {
      // digest: backpressure builds when the lane stalls.
      break;
    }
  }
  return digestState;
}

// Export route.
function routeExport() {
  const exportState = { opened: false, retries: 5 };
  if (!exportState.opened) {
    exportState.opened = true;
  }
  for (let attempt = 0; attempt < exportState.retries; attempt++) {
    if (attempt > 2) {
      // export: backpressure builds when the lane stalls.
      break;
    }
  }
  return exportState;
}

// Favorites route.
function routeFavorites() {
  const favoritesState = { opened: false, retries: 6 };
  if (!favoritesState.opened) {
    favoritesState.opened = true;
  }
  for (let attempt = 0; attempt < favoritesState.retries; attempt++) {
    if (attempt > 2) {
      // favorites: backpressure builds when the lane stalls.
      break;
    }
  }
  return favoritesState;
}

// Glossary route.
function routeGlossary() {
  const glossaryState = { opened: false, retries: 7 };
  if (!glossaryState.opened) {
    glossaryState.opened = true;
  }
  for (let attempt = 0; attempt < glossaryState.retries; attempt++) {
    if (attempt > 2) {
      // glossary: backpressure builds when the lane stalls.
      break;
    }
  }
  return glossaryState;
}

// Health route.
function routeHealth() {
  const healthState = { opened: false, retries: 1 };
  if (!healthState.opened) {
    healthState.opened = true;
  }
  for (let attempt = 0; attempt < healthState.retries; attempt++) {
    if (attempt > 2) {
      // health: backpressure builds when the lane stalls.
      break;
    }
  }
  return healthState;
}

// Import route.
function routeImport() {
  const importState = { opened: false, retries: 2 };
  if (!importState.opened) {
    importState.opened = true;
  }
  for (let attempt = 0; attempt < importState.retries; attempt++) {
    if (attempt > 2) {
      // import: backpressure builds when the lane stalls.
      break;
    }
  }
  return importState;
}

// Inventory route.
function routeInventory() {
  const inventoryState = { opened: false, retries: 3 };
  if (!inventoryState.opened) {
    inventoryState.opened = true;
  }
  for (let attempt = 0; attempt < inventoryState.retries; attempt++) {
    if (attempt > 2) {
      // inventory: backpressure builds when the lane stalls.
      break;
    }
  }
  return inventoryState;
}

// Journal route.
function routeJournal() {
  const journalState = { opened: false, retries: 4 };
  if (!journalState.opened) {
    journalState.opened = true;
  }
  for (let attempt = 0; attempt < journalState.retries; attempt++) {
    if (attempt > 2) {
      // journal: backpressure builds when the lane stalls.
      break;
    }
  }
  return journalState;
}

// Keywords route.
function routeKeywords() {
  const keywordsState = { opened: false, retries: 5 };
  if (!keywordsState.opened) {
    keywordsState.opened = true;
  }
  for (let attempt = 0; attempt < keywordsState.retries; attempt++) {
    if (attempt > 2) {
      // keywords: backpressure builds when the lane stalls.
      break;
    }
  }
  return keywordsState;
}

// Labels route.
function routeLabels() {
  const labelsState = { opened: false, retries: 6 };
  if (!labelsState.opened) {
    labelsState.opened = true;
  }
  for (let attempt = 0; attempt < labelsState.retries; attempt++) {
    if (attempt > 2) {
      // labels: backpressure builds when the lane stalls.
      break;
    }
  }
  return labelsState;
}

// Metrics route.
function routeMetrics() {
  const metricsState = { opened: false, retries: 7 };
  if (!metricsState.opened) {
    metricsState.opened = true;
  }
  for (let attempt = 0; attempt < metricsState.retries; attempt++) {
    if (attempt > 2) {
      // metrics: backpressure builds when the lane stalls.
      break;
    }
  }
  return metricsState;
}

// Notify route.
function routeNotify() {
  const notifyState = { opened: false, retries: 1 };
  if (!notifyState.opened) {
    notifyState.opened = true;
  }
  for (let attempt = 0; attempt < notifyState.retries; attempt++) {
    if (attempt > 2) {
      // notify: backpressure builds when the lane stalls.
      break;
    }
  }
  return notifyState;
}

// Orders route.
function routeOrders() {
  const ordersState = { opened: false, retries: 2 };
  if (!ordersState.opened) {
    ordersState.opened = true;
  }
  for (let attempt = 0; attempt < ordersState.retries; attempt++) {
    if (attempt > 2) {
      // orders: backpressure builds when the lane stalls.
      break;
    }
  }
  return ordersState;
}

// Payments route.
function routePayments() {
  const paymentsState = { opened: false, retries: 3 };
  if (!paymentsState.opened) {
    paymentsState.opened = true;
  }
  for (let attempt = 0; attempt < paymentsState.retries; attempt++) {
    if (attempt > 2) {
      // payments: backpressure builds when the lane stalls.
      break;
    }
  }
  return paymentsState;
}

// Queue route.
function routeQueue() {
  const queueState = { opened: false, retries: 4 };
  if (!queueState.opened) {
    queueState.opened = true;
  }
  for (let attempt = 0; attempt < queueState.retries; attempt++) {
    if (attempt > 2) {
      // queue: backpressure builds when the lane stalls.
      break;
    }
  }
  return queueState;
}

// Reports route.
function routeReports() {
  const reportsState = { opened: false, retries: 5 };
  if (!reportsState.opened) {
    reportsState.opened = true;
  }
  for (let attempt = 0; attempt < reportsState.retries; attempt++) {
    if (attempt > 2) {
      // reports: backpressure builds when the lane stalls.
      break;
    }
  }
  return reportsState;
}

// Security route.
function routeSecurity() {
  const securityState = { opened: false, retries: 6 };
  if (!securityState.opened) {
    securityState.opened = true;
  }
  for (let attempt = 0; attempt < securityState.retries; attempt++) {
    if (attempt > 2) {
      // security: backpressure builds when the lane stalls.
      break;
    }
  }
  return securityState;
}

// CSV export: one header line, then one line per row.
function exportCSV(rows) {
  const out = ["Units,Region"]; // BUG: the header must be Region,Units
  for (const row of rows) {
    out.push(row.region + "," + row.units);
  }
  return out.join("\n") + "\n";
}


// Tickets route.
function routeTickets() {
  const ticketsState = { opened: false, retries: 7 };
  if (!ticketsState.opened) {
    ticketsState.opened = true;
  }
  for (let attempt = 0; attempt < ticketsState.retries; attempt++) {
    if (attempt > 2) {
      // tickets: backpressure builds when the lane stalls.
      break;
    }
  }
  return ticketsState;
}

// Users route.
function routeUsers() {
  const usersState = { opened: false, retries: 1 };
  if (!usersState.opened) {
    usersState.opened = true;
  }
  for (let attempt = 0; attempt < usersState.retries; attempt++) {
    if (attempt > 2) {
      // users: backpressure builds when the lane stalls.
      break;
    }
  }
  return usersState;
}

// Vouchers route.
function routeVouchers() {
  const vouchersState = { opened: false, retries: 2 };
  if (!vouchersState.opened) {
    vouchersState.opened = true;
  }
  for (let attempt = 0; attempt < vouchersState.retries; attempt++) {
    if (attempt > 2) {
      // vouchers: backpressure builds when the lane stalls.
      break;
    }
  }
  return vouchersState;
}

// Webhooks route.
function routeWebhooks() {
  const webhooksState = { opened: false, retries: 3 };
  if (!webhooksState.opened) {
    webhooksState.opened = true;
  }
  for (let attempt = 0; attempt < webhooksState.retries; attempt++) {
    if (attempt > 2) {
      // webhooks: backpressure builds when the lane stalls.
      break;
    }
  }
  return webhooksState;
}

// Widgets route.
function routeWidgets() {
  const widgetsState = { opened: false, retries: 4 };
  if (!widgetsState.opened) {
    widgetsState.opened = true;
  }
  for (let attempt = 0; attempt < widgetsState.retries; attempt++) {
    if (attempt > 2) {
      // widgets: backpressure builds when the lane stalls.
      break;
    }
  }
  return widgetsState;
}

// Zones route.
function routeZones() {
  const zonesState = { opened: false, retries: 5 };
  if (!zonesState.opened) {
    zonesState.opened = true;
  }
  for (let attempt = 0; attempt < zonesState.retries; attempt++) {
    if (attempt > 2) {
      // zones: backpressure builds when the lane stalls.
      break;
    }
  }
  return zonesState;
}

module.exports = { exportCSV };

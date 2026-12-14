import { queryOptions, type QueryClient } from "@tanstack/react-query";

import {
  allocateSalesOrder,
  createShipments,
  dispatchShipment,
  getShipment,
  listAllocations,
  listShipments,
  recordPick,
  registerPackages,
  releaseAllocation,
  type AllocationRunOut,
  type DispatchInput,
  type PackageInput,
  type PickLineInput,
  type ShipmentCreateOut,
  type ShipmentListParams,
  type ShipmentOut,
} from "./api";

export const fulfilmentKeys = {
  allocations: (salesOrderId: string) =>
    ["fulfilment", "allocations", salesOrderId] as const,
  shipments: (params: ShipmentListParams) =>
    ["fulfilment", "shipments", params] as const,
  shipment: (shipmentId: string) =>
    ["fulfilment", "shipment", shipmentId] as const,
};

export function allocationsQueryOptions(
  salesOrderId: string,
  enabled = true,
) {
  return queryOptions({
    queryKey: fulfilmentKeys.allocations(salesOrderId),
    queryFn: ({ signal }) => listAllocations(salesOrderId, signal),
    enabled: Boolean(salesOrderId) && enabled,
    retry: false,
  });
}

export function shipmentsQueryOptions(params: ShipmentListParams = {}) {
  return queryOptions({
    queryKey: fulfilmentKeys.shipments(params),
    queryFn: ({ signal }) => listShipments(params, signal),
  });
}

export function shipmentsForOrderQueryOptions(
  salesOrderId: string,
  enabled = true,
) {
  return queryOptions({
    queryKey: fulfilmentKeys.shipments({ salesOrderId, pageSize: 100 }),
    queryFn: ({ signal }) =>
      listShipments({ salesOrderId, pageSize: 100 }, signal),
    enabled: Boolean(salesOrderId) && enabled,
    retry: false,
  });
}

export function shipmentQueryOptions(shipmentId: string) {
  return queryOptions({
    queryKey: fulfilmentKeys.shipment(shipmentId),
    queryFn: ({ signal }) => getShipment(shipmentId, signal),
    enabled: Boolean(shipmentId),
  });
}

function invalidateFulfilment(
  queryClient: QueryClient,
  salesOrderId?: string,
  shipmentId?: string,
): void {
  void queryClient.invalidateQueries({ queryKey: ["fulfilment", "shipments"] });
  if (shipmentId) {
    void queryClient.invalidateQueries({
      queryKey: fulfilmentKeys.shipment(shipmentId),
    });
  }
  if (salesOrderId) {
    void queryClient.invalidateQueries({
      queryKey: fulfilmentKeys.allocations(salesOrderId),
    });
    void queryClient.invalidateQueries({
      queryKey: ["sales", "sales-order", salesOrderId],
    });
  }
  void queryClient.invalidateQueries({ queryKey: ["sales", "sales-orders"] });
  // Allocation/dispatch move the allocated and on-hand figures on the
  // stock screens too.
  void queryClient.invalidateQueries({
    queryKey: ["inventory", "stock-balances"],
  });
}

export async function allocateSalesOrderAndInvalidate(
  queryClient: QueryClient,
  salesOrderId: string,
): Promise<AllocationRunOut> {
  const result = await allocateSalesOrder(salesOrderId);
  invalidateFulfilment(queryClient, salesOrderId);
  return result;
}

export async function releaseAllocationAndInvalidate(
  queryClient: QueryClient,
  allocationId: string,
  salesOrderId: string,
  reason?: string | null,
) {
  const released = await releaseAllocation(allocationId, reason);
  invalidateFulfilment(queryClient, salesOrderId);
  return released;
}

export async function createShipmentsAndInvalidate(
  queryClient: QueryClient,
  salesOrderId: string,
): Promise<ShipmentCreateOut> {
  const created = await createShipments({ sales_order_id: salesOrderId });
  for (const shipment of created.data) {
    queryClient.setQueryData(fulfilmentKeys.shipment(shipment.id), {
      data: shipment,
      etag: `"${shipment.version}"`,
    });
  }
  invalidateFulfilment(queryClient, salesOrderId);
  return created;
}

export async function recordPickAndInvalidate(
  queryClient: QueryClient,
  shipmentId: string,
  salesOrderId: string,
  lines: PickLineInput[],
): Promise<ShipmentOut> {
  const updated = await recordPick(shipmentId, lines);
  invalidateFulfilment(queryClient, salesOrderId, shipmentId);
  return updated;
}

export async function registerPackagesAndInvalidate(
  queryClient: QueryClient,
  shipmentId: string,
  salesOrderId: string,
  packages: PackageInput[],
): Promise<ShipmentOut> {
  const updated = await registerPackages(shipmentId, packages);
  invalidateFulfilment(queryClient, salesOrderId, shipmentId);
  return updated;
}

export async function dispatchShipmentAndInvalidate(
  queryClient: QueryClient,
  shipmentId: string,
  salesOrderId: string,
  input: DispatchInput,
): Promise<ShipmentOut> {
  const updated = await dispatchShipment(shipmentId, input);
  invalidateFulfilment(queryClient, salesOrderId, shipmentId);
  return updated;
}

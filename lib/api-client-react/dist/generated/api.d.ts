import type { QueryKey, UseMutationOptions, UseMutationResult, UseQueryOptions, UseQueryResult } from "@tanstack/react-query";
import type { AddOrderItemBody, Bill, CategoryRevenue, CreateBillBody, CreateMenuItemBody, CreateOrderBody, CreateTableBody, GetTopItemsParams, HealthStatus, HourlySale, ListBillsParams, ListMenuItemsParams, ListOrdersParams, MenuItem, Order, OrderItem, PayBillBody, SalesSummary, Table, TopItem, UpdateMenuItemBody, UpdateOrderBody, UpdateTableBody } from "./api.schemas";
import { customFetch } from "../custom-fetch";
import type { ErrorType, BodyType } from "../custom-fetch";
type AwaitedInput<T> = PromiseLike<T> | T;
type Awaited<O> = O extends AwaitedInput<infer T> ? T : never;
type SecondParameter<T extends (...args: never) => unknown> = Parameters<T>[1];
/**
 * @summary Health check
 */
export declare const getHealthCheckUrl: () => string;
export declare const healthCheck: (options?: RequestInit) => Promise<HealthStatus>;
export declare const getHealthCheckQueryKey: () => readonly ["/api/healthz"];
export declare const getHealthCheckQueryOptions: <TData = Awaited<ReturnType<typeof healthCheck>>, TError = ErrorType<unknown>>(options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof healthCheck>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof healthCheck>>, TError, TData> & {
    queryKey: QueryKey;
};
export type HealthCheckQueryResult = NonNullable<Awaited<ReturnType<typeof healthCheck>>>;
export type HealthCheckQueryError = ErrorType<unknown>;
/**
 * @summary Health check
 */
export declare function useHealthCheck<TData = Awaited<ReturnType<typeof healthCheck>>, TError = ErrorType<unknown>>(options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof healthCheck>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
/**
 * @summary List all venue tables with current status
 */
export declare const getListTablesUrl: () => string;
export declare const listTables: (options?: RequestInit) => Promise<Table[]>;
export declare const getListTablesQueryKey: () => readonly ["/api/tables"];
export declare const getListTablesQueryOptions: <TData = Awaited<ReturnType<typeof listTables>>, TError = ErrorType<unknown>>(options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof listTables>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof listTables>>, TError, TData> & {
    queryKey: QueryKey;
};
export type ListTablesQueryResult = NonNullable<Awaited<ReturnType<typeof listTables>>>;
export type ListTablesQueryError = ErrorType<unknown>;
/**
 * @summary List all venue tables with current status
 */
export declare function useListTables<TData = Awaited<ReturnType<typeof listTables>>, TError = ErrorType<unknown>>(options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof listTables>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
/**
 * @summary Create a new table
 */
export declare const getCreateTableUrl: () => string;
export declare const createTable: (createTableBody: CreateTableBody, options?: RequestInit) => Promise<Table>;
export declare const getCreateTableMutationOptions: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof createTable>>, TError, {
        data: BodyType<CreateTableBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationOptions<Awaited<ReturnType<typeof createTable>>, TError, {
    data: BodyType<CreateTableBody>;
}, TContext>;
export type CreateTableMutationResult = NonNullable<Awaited<ReturnType<typeof createTable>>>;
export type CreateTableMutationBody = BodyType<CreateTableBody>;
export type CreateTableMutationError = ErrorType<unknown>;
/**
 * @summary Create a new table
 */
export declare const useCreateTable: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof createTable>>, TError, {
        data: BodyType<CreateTableBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationResult<Awaited<ReturnType<typeof createTable>>, TError, {
    data: BodyType<CreateTableBody>;
}, TContext>;
/**
 * @summary Get table details
 */
export declare const getGetTableUrl: (tableId: number) => string;
export declare const getTable: (tableId: number, options?: RequestInit) => Promise<Table>;
export declare const getGetTableQueryKey: (tableId: number) => readonly [`/api/tables/${number}`];
export declare const getGetTableQueryOptions: <TData = Awaited<ReturnType<typeof getTable>>, TError = ErrorType<unknown>>(tableId: number, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getTable>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof getTable>>, TError, TData> & {
    queryKey: QueryKey;
};
export type GetTableQueryResult = NonNullable<Awaited<ReturnType<typeof getTable>>>;
export type GetTableQueryError = ErrorType<unknown>;
/**
 * @summary Get table details
 */
export declare function useGetTable<TData = Awaited<ReturnType<typeof getTable>>, TError = ErrorType<unknown>>(tableId: number, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getTable>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
/**
 * @summary Update table status
 */
export declare const getUpdateTableUrl: (tableId: number) => string;
export declare const updateTable: (tableId: number, updateTableBody: UpdateTableBody, options?: RequestInit) => Promise<Table>;
export declare const getUpdateTableMutationOptions: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof updateTable>>, TError, {
        tableId: number;
        data: BodyType<UpdateTableBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationOptions<Awaited<ReturnType<typeof updateTable>>, TError, {
    tableId: number;
    data: BodyType<UpdateTableBody>;
}, TContext>;
export type UpdateTableMutationResult = NonNullable<Awaited<ReturnType<typeof updateTable>>>;
export type UpdateTableMutationBody = BodyType<UpdateTableBody>;
export type UpdateTableMutationError = ErrorType<unknown>;
/**
 * @summary Update table status
 */
export declare const useUpdateTable: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof updateTable>>, TError, {
        tableId: number;
        data: BodyType<UpdateTableBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationResult<Awaited<ReturnType<typeof updateTable>>, TError, {
    tableId: number;
    data: BodyType<UpdateTableBody>;
}, TContext>;
/**
 * @summary List all menu items
 */
export declare const getListMenuItemsUrl: (params?: ListMenuItemsParams) => string;
export declare const listMenuItems: (params?: ListMenuItemsParams, options?: RequestInit) => Promise<MenuItem[]>;
export declare const getListMenuItemsQueryKey: (params?: ListMenuItemsParams) => readonly ["/api/menu", ...ListMenuItemsParams[]];
export declare const getListMenuItemsQueryOptions: <TData = Awaited<ReturnType<typeof listMenuItems>>, TError = ErrorType<unknown>>(params?: ListMenuItemsParams, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof listMenuItems>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof listMenuItems>>, TError, TData> & {
    queryKey: QueryKey;
};
export type ListMenuItemsQueryResult = NonNullable<Awaited<ReturnType<typeof listMenuItems>>>;
export type ListMenuItemsQueryError = ErrorType<unknown>;
/**
 * @summary List all menu items
 */
export declare function useListMenuItems<TData = Awaited<ReturnType<typeof listMenuItems>>, TError = ErrorType<unknown>>(params?: ListMenuItemsParams, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof listMenuItems>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
/**
 * @summary Create a menu item
 */
export declare const getCreateMenuItemUrl: () => string;
export declare const createMenuItem: (createMenuItemBody: CreateMenuItemBody, options?: RequestInit) => Promise<MenuItem>;
export declare const getCreateMenuItemMutationOptions: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof createMenuItem>>, TError, {
        data: BodyType<CreateMenuItemBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationOptions<Awaited<ReturnType<typeof createMenuItem>>, TError, {
    data: BodyType<CreateMenuItemBody>;
}, TContext>;
export type CreateMenuItemMutationResult = NonNullable<Awaited<ReturnType<typeof createMenuItem>>>;
export type CreateMenuItemMutationBody = BodyType<CreateMenuItemBody>;
export type CreateMenuItemMutationError = ErrorType<unknown>;
/**
 * @summary Create a menu item
 */
export declare const useCreateMenuItem: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof createMenuItem>>, TError, {
        data: BodyType<CreateMenuItemBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationResult<Awaited<ReturnType<typeof createMenuItem>>, TError, {
    data: BodyType<CreateMenuItemBody>;
}, TContext>;
/**
 * @summary Update a menu item
 */
export declare const getUpdateMenuItemUrl: (itemId: number) => string;
export declare const updateMenuItem: (itemId: number, updateMenuItemBody: UpdateMenuItemBody, options?: RequestInit) => Promise<MenuItem>;
export declare const getUpdateMenuItemMutationOptions: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof updateMenuItem>>, TError, {
        itemId: number;
        data: BodyType<UpdateMenuItemBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationOptions<Awaited<ReturnType<typeof updateMenuItem>>, TError, {
    itemId: number;
    data: BodyType<UpdateMenuItemBody>;
}, TContext>;
export type UpdateMenuItemMutationResult = NonNullable<Awaited<ReturnType<typeof updateMenuItem>>>;
export type UpdateMenuItemMutationBody = BodyType<UpdateMenuItemBody>;
export type UpdateMenuItemMutationError = ErrorType<unknown>;
/**
 * @summary Update a menu item
 */
export declare const useUpdateMenuItem: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof updateMenuItem>>, TError, {
        itemId: number;
        data: BodyType<UpdateMenuItemBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationResult<Awaited<ReturnType<typeof updateMenuItem>>, TError, {
    itemId: number;
    data: BodyType<UpdateMenuItemBody>;
}, TContext>;
/**
 * @summary Delete a menu item
 */
export declare const getDeleteMenuItemUrl: (itemId: number) => string;
export declare const deleteMenuItem: (itemId: number, options?: RequestInit) => Promise<void>;
export declare const getDeleteMenuItemMutationOptions: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof deleteMenuItem>>, TError, {
        itemId: number;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationOptions<Awaited<ReturnType<typeof deleteMenuItem>>, TError, {
    itemId: number;
}, TContext>;
export type DeleteMenuItemMutationResult = NonNullable<Awaited<ReturnType<typeof deleteMenuItem>>>;
export type DeleteMenuItemMutationError = ErrorType<unknown>;
/**
 * @summary Delete a menu item
 */
export declare const useDeleteMenuItem: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof deleteMenuItem>>, TError, {
        itemId: number;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationResult<Awaited<ReturnType<typeof deleteMenuItem>>, TError, {
    itemId: number;
}, TContext>;
/**
 * @summary List all menu categories
 */
export declare const getListCategoriesUrl: () => string;
export declare const listCategories: (options?: RequestInit) => Promise<string[]>;
export declare const getListCategoriesQueryKey: () => readonly ["/api/menu/categories"];
export declare const getListCategoriesQueryOptions: <TData = Awaited<ReturnType<typeof listCategories>>, TError = ErrorType<unknown>>(options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof listCategories>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof listCategories>>, TError, TData> & {
    queryKey: QueryKey;
};
export type ListCategoriesQueryResult = NonNullable<Awaited<ReturnType<typeof listCategories>>>;
export type ListCategoriesQueryError = ErrorType<unknown>;
/**
 * @summary List all menu categories
 */
export declare function useListCategories<TData = Awaited<ReturnType<typeof listCategories>>, TError = ErrorType<unknown>>(options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof listCategories>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
/**
 * @summary List orders
 */
export declare const getListOrdersUrl: (params?: ListOrdersParams) => string;
export declare const listOrders: (params?: ListOrdersParams, options?: RequestInit) => Promise<Order[]>;
export declare const getListOrdersQueryKey: (params?: ListOrdersParams) => readonly ["/api/orders", ...ListOrdersParams[]];
export declare const getListOrdersQueryOptions: <TData = Awaited<ReturnType<typeof listOrders>>, TError = ErrorType<unknown>>(params?: ListOrdersParams, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof listOrders>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof listOrders>>, TError, TData> & {
    queryKey: QueryKey;
};
export type ListOrdersQueryResult = NonNullable<Awaited<ReturnType<typeof listOrders>>>;
export type ListOrdersQueryError = ErrorType<unknown>;
/**
 * @summary List orders
 */
export declare function useListOrders<TData = Awaited<ReturnType<typeof listOrders>>, TError = ErrorType<unknown>>(params?: ListOrdersParams, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof listOrders>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
/**
 * @summary Create a new order for a table
 */
export declare const getCreateOrderUrl: () => string;
export declare const createOrder: (createOrderBody: CreateOrderBody, options?: RequestInit) => Promise<Order>;
export declare const getCreateOrderMutationOptions: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof createOrder>>, TError, {
        data: BodyType<CreateOrderBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationOptions<Awaited<ReturnType<typeof createOrder>>, TError, {
    data: BodyType<CreateOrderBody>;
}, TContext>;
export type CreateOrderMutationResult = NonNullable<Awaited<ReturnType<typeof createOrder>>>;
export type CreateOrderMutationBody = BodyType<CreateOrderBody>;
export type CreateOrderMutationError = ErrorType<unknown>;
/**
 * @summary Create a new order for a table
 */
export declare const useCreateOrder: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof createOrder>>, TError, {
        data: BodyType<CreateOrderBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationResult<Awaited<ReturnType<typeof createOrder>>, TError, {
    data: BodyType<CreateOrderBody>;
}, TContext>;
/**
 * @summary Get order details with line items
 */
export declare const getGetOrderUrl: (orderId: number) => string;
export declare const getOrder: (orderId: number, options?: RequestInit) => Promise<Order>;
export declare const getGetOrderQueryKey: (orderId: number) => readonly [`/api/orders/${number}`];
export declare const getGetOrderQueryOptions: <TData = Awaited<ReturnType<typeof getOrder>>, TError = ErrorType<unknown>>(orderId: number, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getOrder>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof getOrder>>, TError, TData> & {
    queryKey: QueryKey;
};
export type GetOrderQueryResult = NonNullable<Awaited<ReturnType<typeof getOrder>>>;
export type GetOrderQueryError = ErrorType<unknown>;
/**
 * @summary Get order details with line items
 */
export declare function useGetOrder<TData = Awaited<ReturnType<typeof getOrder>>, TError = ErrorType<unknown>>(orderId: number, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getOrder>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
/**
 * @summary Update order status
 */
export declare const getUpdateOrderUrl: (orderId: number) => string;
export declare const updateOrder: (orderId: number, updateOrderBody: UpdateOrderBody, options?: RequestInit) => Promise<Order>;
export declare const getUpdateOrderMutationOptions: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof updateOrder>>, TError, {
        orderId: number;
        data: BodyType<UpdateOrderBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationOptions<Awaited<ReturnType<typeof updateOrder>>, TError, {
    orderId: number;
    data: BodyType<UpdateOrderBody>;
}, TContext>;
export type UpdateOrderMutationResult = NonNullable<Awaited<ReturnType<typeof updateOrder>>>;
export type UpdateOrderMutationBody = BodyType<UpdateOrderBody>;
export type UpdateOrderMutationError = ErrorType<unknown>;
/**
 * @summary Update order status
 */
export declare const useUpdateOrder: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof updateOrder>>, TError, {
        orderId: number;
        data: BodyType<UpdateOrderBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationResult<Awaited<ReturnType<typeof updateOrder>>, TError, {
    orderId: number;
    data: BodyType<UpdateOrderBody>;
}, TContext>;
/**
 * @summary Add item to order
 */
export declare const getAddOrderItemUrl: (orderId: number) => string;
export declare const addOrderItem: (orderId: number, addOrderItemBody: AddOrderItemBody, options?: RequestInit) => Promise<OrderItem>;
export declare const getAddOrderItemMutationOptions: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof addOrderItem>>, TError, {
        orderId: number;
        data: BodyType<AddOrderItemBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationOptions<Awaited<ReturnType<typeof addOrderItem>>, TError, {
    orderId: number;
    data: BodyType<AddOrderItemBody>;
}, TContext>;
export type AddOrderItemMutationResult = NonNullable<Awaited<ReturnType<typeof addOrderItem>>>;
export type AddOrderItemMutationBody = BodyType<AddOrderItemBody>;
export type AddOrderItemMutationError = ErrorType<unknown>;
/**
 * @summary Add item to order
 */
export declare const useAddOrderItem: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof addOrderItem>>, TError, {
        orderId: number;
        data: BodyType<AddOrderItemBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationResult<Awaited<ReturnType<typeof addOrderItem>>, TError, {
    orderId: number;
    data: BodyType<AddOrderItemBody>;
}, TContext>;
/**
 * @summary Remove item from order
 */
export declare const getRemoveOrderItemUrl: (orderId: number, itemId: number) => string;
export declare const removeOrderItem: (orderId: number, itemId: number, options?: RequestInit) => Promise<void>;
export declare const getRemoveOrderItemMutationOptions: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof removeOrderItem>>, TError, {
        orderId: number;
        itemId: number;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationOptions<Awaited<ReturnType<typeof removeOrderItem>>, TError, {
    orderId: number;
    itemId: number;
}, TContext>;
export type RemoveOrderItemMutationResult = NonNullable<Awaited<ReturnType<typeof removeOrderItem>>>;
export type RemoveOrderItemMutationError = ErrorType<unknown>;
/**
 * @summary Remove item from order
 */
export declare const useRemoveOrderItem: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof removeOrderItem>>, TError, {
        orderId: number;
        itemId: number;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationResult<Awaited<ReturnType<typeof removeOrderItem>>, TError, {
    orderId: number;
    itemId: number;
}, TContext>;
/**
 * @summary List all bills
 */
export declare const getListBillsUrl: (params?: ListBillsParams) => string;
export declare const listBills: (params?: ListBillsParams, options?: RequestInit) => Promise<Bill[]>;
export declare const getListBillsQueryKey: (params?: ListBillsParams) => readonly ["/api/bills", ...ListBillsParams[]];
export declare const getListBillsQueryOptions: <TData = Awaited<ReturnType<typeof listBills>>, TError = ErrorType<unknown>>(params?: ListBillsParams, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof listBills>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof listBills>>, TError, TData> & {
    queryKey: QueryKey;
};
export type ListBillsQueryResult = NonNullable<Awaited<ReturnType<typeof listBills>>>;
export type ListBillsQueryError = ErrorType<unknown>;
/**
 * @summary List all bills
 */
export declare function useListBills<TData = Awaited<ReturnType<typeof listBills>>, TError = ErrorType<unknown>>(params?: ListBillsParams, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof listBills>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
/**
 * @summary Generate bill from order
 */
export declare const getCreateBillUrl: () => string;
export declare const createBill: (createBillBody: CreateBillBody, options?: RequestInit) => Promise<Bill>;
export declare const getCreateBillMutationOptions: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof createBill>>, TError, {
        data: BodyType<CreateBillBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationOptions<Awaited<ReturnType<typeof createBill>>, TError, {
    data: BodyType<CreateBillBody>;
}, TContext>;
export type CreateBillMutationResult = NonNullable<Awaited<ReturnType<typeof createBill>>>;
export type CreateBillMutationBody = BodyType<CreateBillBody>;
export type CreateBillMutationError = ErrorType<unknown>;
/**
 * @summary Generate bill from order
 */
export declare const useCreateBill: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof createBill>>, TError, {
        data: BodyType<CreateBillBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationResult<Awaited<ReturnType<typeof createBill>>, TError, {
    data: BodyType<CreateBillBody>;
}, TContext>;
/**
 * @summary Get bill details
 */
export declare const getGetBillUrl: (billId: number) => string;
export declare const getBill: (billId: number, options?: RequestInit) => Promise<Bill>;
export declare const getGetBillQueryKey: (billId: number) => readonly [`/api/bills/${number}`];
export declare const getGetBillQueryOptions: <TData = Awaited<ReturnType<typeof getBill>>, TError = ErrorType<unknown>>(billId: number, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getBill>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof getBill>>, TError, TData> & {
    queryKey: QueryKey;
};
export type GetBillQueryResult = NonNullable<Awaited<ReturnType<typeof getBill>>>;
export type GetBillQueryError = ErrorType<unknown>;
/**
 * @summary Get bill details
 */
export declare function useGetBill<TData = Awaited<ReturnType<typeof getBill>>, TError = ErrorType<unknown>>(billId: number, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getBill>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
/**
 * @summary Process payment for a bill
 */
export declare const getPayBillUrl: (billId: number) => string;
export declare const payBill: (billId: number, payBillBody: PayBillBody, options?: RequestInit) => Promise<Bill>;
export declare const getPayBillMutationOptions: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof payBill>>, TError, {
        billId: number;
        data: BodyType<PayBillBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationOptions<Awaited<ReturnType<typeof payBill>>, TError, {
    billId: number;
    data: BodyType<PayBillBody>;
}, TContext>;
export type PayBillMutationResult = NonNullable<Awaited<ReturnType<typeof payBill>>>;
export type PayBillMutationBody = BodyType<PayBillBody>;
export type PayBillMutationError = ErrorType<unknown>;
/**
 * @summary Process payment for a bill
 */
export declare const usePayBill: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof payBill>>, TError, {
        billId: number;
        data: BodyType<PayBillBody>;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationResult<Awaited<ReturnType<typeof payBill>>, TError, {
    billId: number;
    data: BodyType<PayBillBody>;
}, TContext>;
/**
 * @summary Void a bill
 */
export declare const getVoidBillUrl: (billId: number) => string;
export declare const voidBill: (billId: number, options?: RequestInit) => Promise<Bill>;
export declare const getVoidBillMutationOptions: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof voidBill>>, TError, {
        billId: number;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationOptions<Awaited<ReturnType<typeof voidBill>>, TError, {
    billId: number;
}, TContext>;
export type VoidBillMutationResult = NonNullable<Awaited<ReturnType<typeof voidBill>>>;
export type VoidBillMutationError = ErrorType<unknown>;
/**
 * @summary Void a bill
 */
export declare const useVoidBill: <TError = ErrorType<unknown>, TContext = unknown>(options?: {
    mutation?: UseMutationOptions<Awaited<ReturnType<typeof voidBill>>, TError, {
        billId: number;
    }, TContext>;
    request?: SecondParameter<typeof customFetch>;
}) => UseMutationResult<Awaited<ReturnType<typeof voidBill>>, TError, {
    billId: number;
}, TContext>;
/**
 * @summary Get today's and this week's sales summary
 */
export declare const getGetSalesSummaryUrl: () => string;
export declare const getSalesSummary: (options?: RequestInit) => Promise<SalesSummary>;
export declare const getGetSalesSummaryQueryKey: () => readonly ["/api/reports/sales-summary"];
export declare const getGetSalesSummaryQueryOptions: <TData = Awaited<ReturnType<typeof getSalesSummary>>, TError = ErrorType<unknown>>(options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getSalesSummary>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof getSalesSummary>>, TError, TData> & {
    queryKey: QueryKey;
};
export type GetSalesSummaryQueryResult = NonNullable<Awaited<ReturnType<typeof getSalesSummary>>>;
export type GetSalesSummaryQueryError = ErrorType<unknown>;
/**
 * @summary Get today's and this week's sales summary
 */
export declare function useGetSalesSummary<TData = Awaited<ReturnType<typeof getSalesSummary>>, TError = ErrorType<unknown>>(options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getSalesSummary>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
/**
 * @summary Get top selling menu items
 */
export declare const getGetTopItemsUrl: (params?: GetTopItemsParams) => string;
export declare const getTopItems: (params?: GetTopItemsParams, options?: RequestInit) => Promise<TopItem[]>;
export declare const getGetTopItemsQueryKey: (params?: GetTopItemsParams) => readonly ["/api/reports/top-items", ...GetTopItemsParams[]];
export declare const getGetTopItemsQueryOptions: <TData = Awaited<ReturnType<typeof getTopItems>>, TError = ErrorType<unknown>>(params?: GetTopItemsParams, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getTopItems>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof getTopItems>>, TError, TData> & {
    queryKey: QueryKey;
};
export type GetTopItemsQueryResult = NonNullable<Awaited<ReturnType<typeof getTopItems>>>;
export type GetTopItemsQueryError = ErrorType<unknown>;
/**
 * @summary Get top selling menu items
 */
export declare function useGetTopItems<TData = Awaited<ReturnType<typeof getTopItems>>, TError = ErrorType<unknown>>(params?: GetTopItemsParams, options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getTopItems>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
/**
 * @summary Revenue breakdown by menu category
 */
export declare const getGetRevenueByCategoryUrl: () => string;
export declare const getRevenueByCategory: (options?: RequestInit) => Promise<CategoryRevenue[]>;
export declare const getGetRevenueByCategoryQueryKey: () => readonly ["/api/reports/revenue-by-category"];
export declare const getGetRevenueByCategoryQueryOptions: <TData = Awaited<ReturnType<typeof getRevenueByCategory>>, TError = ErrorType<unknown>>(options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getRevenueByCategory>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof getRevenueByCategory>>, TError, TData> & {
    queryKey: QueryKey;
};
export type GetRevenueByCategoryQueryResult = NonNullable<Awaited<ReturnType<typeof getRevenueByCategory>>>;
export type GetRevenueByCategoryQueryError = ErrorType<unknown>;
/**
 * @summary Revenue breakdown by menu category
 */
export declare function useGetRevenueByCategory<TData = Awaited<ReturnType<typeof getRevenueByCategory>>, TError = ErrorType<unknown>>(options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getRevenueByCategory>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
/**
 * @summary Hourly sales data for today
 */
export declare const getGetHourlySalesUrl: () => string;
export declare const getHourlySales: (options?: RequestInit) => Promise<HourlySale[]>;
export declare const getGetHourlySalesQueryKey: () => readonly ["/api/reports/hourly-sales"];
export declare const getGetHourlySalesQueryOptions: <TData = Awaited<ReturnType<typeof getHourlySales>>, TError = ErrorType<unknown>>(options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getHourlySales>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}) => UseQueryOptions<Awaited<ReturnType<typeof getHourlySales>>, TError, TData> & {
    queryKey: QueryKey;
};
export type GetHourlySalesQueryResult = NonNullable<Awaited<ReturnType<typeof getHourlySales>>>;
export type GetHourlySalesQueryError = ErrorType<unknown>;
/**
 * @summary Hourly sales data for today
 */
export declare function useGetHourlySales<TData = Awaited<ReturnType<typeof getHourlySales>>, TError = ErrorType<unknown>>(options?: {
    query?: UseQueryOptions<Awaited<ReturnType<typeof getHourlySales>>, TError, TData>;
    request?: SecondParameter<typeof customFetch>;
}): UseQueryResult<TData, TError> & {
    queryKey: QueryKey;
};
export {};
//# sourceMappingURL=api.d.ts.map
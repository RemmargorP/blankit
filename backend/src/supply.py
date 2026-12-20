"""Hubs asking for more blankets: delivery hubs ask the main hub, the main hub asks donors."""

if __package__:
    from . import board, trips
else:
    import board
    import trips


def ask_key(hub_id, ask_id):
    # Under CENTRAL#, so a demo reset clears it with the other stock records.
    return {"pk": "CENTRAL#" + hub_id, "sk": "ASK#" + ask_id}


def space(hub):
    """How many more fit on this hub's shelves."""
    stock = hub["available"] + hub["reserved"]
    return max(0, hub.get("maxStock", stock) - stock)


def open_ask(table, hub_id):
    return next((item["ask"] for item in board.scan_items(table)
                 if item.get("ask") and item["ask"]["hubId"] == hub_id and item["ask"]["status"] == "waiting"), None)


def create(table, hub_id, ask_id, quantity):
    key = ask_key(hub_id, ask_id)
    existing = trips.get_item(table, key)
    if existing:
        if existing["ask"]["quantity"] != quantity:
            raise trips.TripConflict("askId is already in use")
        return 200, existing["ask"]
    if open_ask(table, hub_id):
        raise trips.TripConflict("This hub is already waiting for blankets")
    room = space(trips.get_item(table, trips.hub_key(hub_id)))
    if quantity > room:
        raise trips.TripConflict(f"Only {int(room)} more fit on the shelves")
    ask = {"askId": ask_id, "hubId": hub_id, "quantity": quantity, "status": "waiting",
           "createdAt": trips.now_epoch(), "version": 1}
    table.put_item(Item={**key, "ask": ask}, ConditionExpression="attribute_not_exists(pk)")
    return 201, ask


def answer(table, main_id, hub_id, ask_id, decision):
    """The main hub sends the blankets, or for its own ask confirms that the donation arrived."""
    key = ask_key(hub_id, ask_id)
    item = trips.get_item(table, key)
    if not item:
        return 404, {"message": "That request for blankets was not found"}
    ask = item["ask"]
    status = {"approve": "received", "decline": "declined"}[decision]
    if ask["status"] != "waiting":
        if ask["status"] == status:
            return 200, ask
        raise trips.TripConflict("This has already been answered")
    count = ask["quantity"]
    update = trips.versioned_update(table, key, "ask", ask, {"status": status, "answeredAt": trips.now_epoch()})
    writes = [update]
    if decision == "approve":
        if hub_id != main_id:
            free = trips.get_item(table, trips.hub_key(main_id))["available"]
            if free < count:
                raise trips.TripConflict(f"The main hub only has {int(free)} free")
            writes.append({"Update": {
                "TableName": table.name, "Key": trips.hub_key(main_id),
                "UpdateExpression": "ADD #stock :change", "ConditionExpression": "#stock >= :count",
                "ExpressionAttributeNames": {"#stock": "available"},
                "ExpressionAttributeValues": {":change": -count, ":count": count},
            }})
        writes.append({"Update": {
            "TableName": table.name, "Key": trips.hub_key(hub_id),
            "UpdateExpression": "ADD #stock :count", "ConditionExpression": "attribute_exists(pk)",
            "ExpressionAttributeNames": {"#stock": "available"},
            "ExpressionAttributeValues": {":count": count},
        }})
    trips.transaction(table, writes)
    return 200, update["Update"]["ExpressionAttributeValues"][":updated"]

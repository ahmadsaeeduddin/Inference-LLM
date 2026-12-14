class UserError(Exception):
    """An error whose message is shown to the user as-is."""
    status = 400


class ConflictError(UserError):
    status = 409


class NotFoundError(UserError):
    status = 404

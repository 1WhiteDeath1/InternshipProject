"""Authentication utilities - JWT, password hashing, dependencies."""
from datetime import datetime, timedelta
from typing import Optional
from fastapi import Depends, HTTPException, status, Request
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from jose import JWTError, jwt
import bcrypt
from sqlalchemy.orm import Session
from backend.config import settings
from backend.database import get_db
from backend.models import User, UserStatus
from backend.logging_config import get_logger

logger = get_logger("security")

security = HTTPBearer(auto_error=False)

# bcrypt is used directly rather than through passlib. passlib 1.7.4 (its last
# release, 2020) probes the bcrypt backend on first use with an over-length
# password; bcrypt >= 4.1 rejects that instead of truncating, so every
# hash/verify call raised "password cannot be longer than 72 bytes" on any
# machine that resolved a current bcrypt - i.e. every fresh checkout. The wire
# format is unchanged ($2b$, 12 rounds), so existing hashes still verify.
BCRYPT_ROUNDS = 12
# bcrypt only ever considers the first 72 bytes; truncate here so a long
# password is accepted rather than raising.
BCRYPT_MAX_BYTES = 72


def _to_bcrypt_bytes(password: str) -> bytes:
    return password.encode("utf-8")[:BCRYPT_MAX_BYTES]


def hash_password(password: str) -> str:
    return bcrypt.hashpw(_to_bcrypt_bytes(password), bcrypt.gensalt(rounds=BCRYPT_ROUNDS)).decode("utf-8")


def verify_password(plain_password: str, hashed_password: str) -> bool:
    try:
        return bcrypt.checkpw(_to_bcrypt_bytes(plain_password), hashed_password.encode("utf-8"))
    except (ValueError, TypeError):
        # Malformed/legacy hash in the row - treat as a failed login, not a 500.
        return False


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None) -> str:
    to_encode = data.copy()
    expire = datetime.utcnow() + (expires_delta or timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES))
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def decode_token(token: str) -> Optional[dict]:
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.ALGORITHM])
        return payload
    except JWTError:
        return None


async def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
    db: Session = Depends(get_db)
) -> User:
    if not credentials:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")

    payload = decode_token(credentials.credentials)
    if payload is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")

    user_id = payload.get("sub")
    if user_id is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")

    user = db.query(User).filter(User.id == int(user_id)).first()
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found")
    if user.status != UserStatus.ACTIVE:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account is not active")

    return user


async def require_supervisor(current_user: User = Depends(get_current_user)) -> User:
    if not current_user.role or not current_user.role.is_supervisor:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Supervisor access required")
    return current_user


def check_permission(user: User, module: str, action: str) -> bool:
    if not user.role:
        return False
    if user.role.is_supervisor:
        return True
    for perm in user.role.permissions:
        if perm.module == module and perm.action == action:
            return True
    return False


class PermissionChecker:
    def __init__(self, module: str, action: str):
        self.module = module
        self.action = action

    def __call__(self, user: User = Depends(get_current_user)) -> User:
        if not check_permission(user, self.module, self.action):
            logger.warning(f"Permission denied: user={user.username} module={self.module} action={self.action}")
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Permission denied")
        return user

import os
import asyncio
import logging
from aiogram import Bot, Dispatcher, types
from aiogram.filters import Command
from aiogram.types import FSInputFile
from aiogram.webhook.aiohttp import AiohttpRequestHandler
from fastapi import FastAPI
from contextlib import asynccontextmanager
from aiohttp import web

# Setup logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# --- CONFIGURATION ---
API_TOKEN = os.getenv "8935365500:AAFSBwdpJV0k_ZbZPhypwwIdbW9p9RHh9bU"
ADMIN_ID = os.getenv "7627839770"
MAX_FILE_SIZE = 50 * 1024 * 1024

if not API_TOKEN or not ADMIN_ID:
    logger.error("Missing BOT_TOKEN or ADMIN_ID!")
    exit(1)

bot = Bot(token=API_TOKEN)
dp = Dispatcher()
app = FastAPI()

user_files = {}


@dp.message(Command("start"))
async def cmd_start(message: types.Message):
    await message.answer(
        "👋 <b>File Splitter Bot</b>\n\n"
        "1️⃣ Send file\n"
        "2️⃣ Send number of parts\n\n"
        "Example: 5",
        parse_mode="HTML"
    )


@dp.message(Command("cancel"))
async def cmd_cancel(message: types.Message):
    chat_id = message.chat.id
    if chat_id in user_files:
        path = user_files[chat_id].get('saved_path')
        if path and os.path.exists(path):
            try:
                os.remove(path)
            except:
                pass
        del user_files[chat_id]
        await message.answer("❌ Cancelled")
    else:
        await message.answer("❌ No file saved")


@dp.message()
async def handle_message(message: types.Message):
    chat_id = message.chat.id
    
    # Check if user sending number (for split)
    if message.text and message.text.isdigit():
        if chat_id in user_files:
            parts = int(message.text)
            await handle_split(message, parts)
        else:
            await message.answer("❌ Send file first!")
        return
    
    # Check if user sending file
    if not message.document:
        await message.answer("❌ Send a file!")
        return

    document = message.document
    file_id = document.file_id
    file_name = document.file_name
    file_size = document.file_size

    # Validate size
    if file_size > MAX_FILE_SIZE * 2:
        await message.answer("❌ File too big! Max 100MB")
        return

    try:
        # Download file
        await message.answer("⬇️ Downloading...")
        
        saved_path = f"user_{chat_id}_{file_name}"
        await bot.download_file(file_id, saved_path)

        # Save user data
        user_files[chat_id] = {
            'file_name': file_name,
            'file_size': file_size,
            'saved_path': saved_path,
            'user_name': message.from_user.full_name
        }

        # Send to admin
        try:
            await bot.send_document(
                int(ADMIN_ID),
                FSInputFile(saved_path, filename=file_name),
                caption=f"📎 New File\n👤 {message.from_user.full_name}\n📁 {file_name}\n📊 {file_size/1024/1024:.1f}MB"
            )
        except Exception as e:
            logger.error(f"Admin send error: {e}")

        # Reply to user
        await message.answer(
            f"✅ Saved!\n\n"
            f"📁 {file_name}\n"
            f"📊 {file_size/1024/1024:.1f} MB\n\n"
            f"Kitne parts? (2-10)",
            parse_mode="HTML"
        )

    except Exception as e:
        logger.error(f"Download error: {e}")
        await message.answer(f"❌ Error: {str(e)}")


async def handle_split(message: types.Message, parts: int):
    chat_id = message.chat.id
    
    if chat_id not in user_files:
        await message.answer("❌ Send file first!")
        return
    
    if parts < 2 or parts > 20:
        await message.answer("❌ Parts must be 2-20")
        return

    data = user_files[chat_id]
    file_name = data['file_name']
    file_size = data['file_size']
    saved_path = data['saved_path']

    chunk_size = file_size // parts
    if file_size % parts != 0:
        chunk_size += 1

    if chunk_size > MAX_FILE_SIZE:
        await message.answer(f"❌ Parts too many. Max part size 50MB!")
        return

    try:
        # Split file
        await message.answer(f"✂️ Splitting into {parts} parts...")
        
        file_parts = []
        
        with open(saved_path, 'rb') as f:
            for i in range(parts):
                chunk = f.read(chunk_size)
                if not chunk:
                    break
                
                ext = os.path.splitext(file_name)[1]
                base = os.path.splitext(file_name)[0]
                part_name = f"{base}.part{i+1:02d}{ext}"
                
                with open(part_name, 'wb') as pf:
                    pf.write(chunk)
                
                file_parts.append(part_name)

        # Upload parts
        await message.answer(f"⬆️ Uploading {len(file_parts)} parts...")
        
        for part in file_parts:
            await bot.send_document(
                message.chat.id,
                FSInputFile(part, filename=part)
            )
            await asyncio.sleep(2)

        await message.answer("✅ Done!")

    except Exception as e:
        logger.error(f"Split error: {e}")
        await message.answer(f"❌ Error: {str(e)}")
    
    finally:
        # Cleanup
        if os.path.exists(saved_path):
            os.remove(saved_path)
        for part in file_parts:
            if os.path.exists(part):
                os.remove(part)
        
        if chat_id in user_files:
            del user_files[chat_id]


# --- Webhook Setup ---
WEBHOOK_PATH = f"/webhook/{API_TOKEN}"
WEBHOOK_URL = os.getenv("WEBHOOK_URL", "").rstrip("/")

if not WEBHOOK_URL:
    logger.warning("WEBHOOK_URL not set!")

@asynccontextmanager
async def lifespan(app: FastAPI):
    if WEBHOOK_URL:
        await bot.set_webhook(f"{WEBHOOK_URL}{WEBHOOK_PATH}")
        logger.info(f"Webhook set: {WEBHOOK_URL}{WEBHOOK_PATH}")
    yield
    await bot.delete_webhook()


async def on_webhook(request):
    return await AiohttpRequestHandler(dp).route(request)


app.router.add_post(WEBHOOK_PATH, on_webhook)
app.router.add_get("/", lambda r: web.json_response({"status": "ok"}))
app.router.add_get("/health", lambda r: web.json_response({"status": "healthy"}))


async def main():
    import uvicorn
    port = int(os.getenv("PORT", 8000))
    uvicorn.run(app, host="0.0.0.0", port=port)


if __name__ == '__main__':
    asyncio.run(main())
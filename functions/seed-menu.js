/**
 * House of Dopamine (HOD) — Firebase Firestore Menu Seed
 * -------------------------------------------------------
 * Seeds the posBotMenu collection with the REAL HOD menu
 * (extracted from menu pics shared by Khushi, 18 May 2026).
 *
 * Total: ~200 items across Food + Bar.
 *
 * Run from Mac Terminal (NOTE THE QUOTES — path has spaces):
 *
 *   cd ~/Documents/"HOD LIVE APP"/hod-app-complete/cloud-functions/functions
 *   cp /path/to/seed-menu.js .
 *   node seed-menu.js
 *
 * To RE-RUN safely: script first DELETES every doc in posBotMenu, then
 * inserts fresh. So you can edit prices in this file and re-run anytime.
 *
 * FALLBACK if it fails:
 *   - Check that firebase-admin is installed: npm install firebase-admin
 *   - Check service account is set: export GOOGLE_APPLICATION_CREDENTIALS=...
 *   - If still stuck, call your tech contact.
 */

const admin = require("firebase-admin");

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();

// ═══════════════════════════════════════════════════════════════════
// MENU ITEMS  (posBotMenu)
//   v  = veg
//   nv = non-veg
//   price in INR (number)
//   priceNote (string) used only for items with multiple sizes
// ═══════════════════════════════════════════════════════════════════
const menuItems = [
  // ─── BAR · SPIRITS · Single Malt Whisky (30ml) ───
  { name: "Glenfiddich 12 Years", category: "Single Malt Whisky", section: "Bar", veg: true, price: 750 },
  { name: "Laphroaig 10 Years", category: "Single Malt Whisky", section: "Bar", veg: true, price: 700 },
  { name: "Amrut Fusion", category: "Single Malt Whisky", section: "Bar", veg: true, price: 550 },
  { name: "Amrut Amalgam Peated", category: "Single Malt Whisky", section: "Bar", veg: true, price: 450 },
  { name: "Paul John Brilliance", category: "Single Malt Whisky", section: "Bar", veg: true, price: 400 },

  // ─── BAR · Bourbon / Irish Whisky (30ml) ───
  { name: "Jack Daniels No.7", category: "Bourbon / Irish Whisky", section: "Bar", veg: true, price: 550 },
  { name: "Jim Beam", category: "Bourbon / Irish Whisky", section: "Bar", veg: true, price: 450 },
  { name: "Jameson", category: "Bourbon / Irish Whisky", section: "Bar", veg: true, price: 450 },
  { name: "Makers Mark", category: "Bourbon / Irish Whisky", section: "Bar", veg: true, price: 650 },

  // ─── BAR · Blended Scotch Whisky (30ml) ───
  { name: "JW Blue Label", category: "Blended Scotch Whisky", section: "Bar", veg: true, price: 1200 },
  { name: "JW Black Label", category: "Blended Scotch Whisky", section: "Bar", veg: true, price: 700 },
  { name: "Chivas Regal 12 Yrs", category: "Blended Scotch Whisky", section: "Bar", veg: true, price: 650 },
  { name: "JW Red Label", category: "Blended Scotch Whisky", section: "Bar", veg: true, price: 400 },

  // ─── BAR · Indian Blended Whisky (30ml) ───
  { name: "100 Pipers", category: "Indian Blended Whisky", section: "Bar", veg: true, price: 400 },
  { name: "Black Dog 8 Yrs", category: "Indian Blended Whisky", section: "Bar", veg: true, price: 400 },
  { name: "Black & White", category: "Indian Blended Whisky", section: "Bar", veg: true, price: 400 },
  { name: "Teachers Highland Cream", category: "Indian Blended Whisky", section: "Bar", veg: true, price: 350 },
  { name: "Teachers 50", category: "Indian Blended Whisky", section: "Bar", veg: true, price: 400 },
  { name: "Dewars White Label", category: "Indian Blended Whisky", section: "Bar", veg: true, price: 300 },
  { name: "Dewars 12 Yrs", category: "Indian Blended Whisky", section: "Bar", veg: true, price: 600 },
  { name: "Ballantines Finest", category: "Indian Blended Whisky", section: "Bar", veg: true, price: 450 },
  { name: "William Lawson", category: "Indian Blended Whisky", section: "Bar", veg: true, price: 350 },

  // ─── BAR · Vodka (30ml) ───
  { name: "Smirnoff", category: "Vodka", section: "Bar", veg: true, price: 350 },
  { name: "Grey Goose", category: "Vodka", section: "Bar", veg: true, price: 600 },
  { name: "Skyy", category: "Vodka", section: "Bar", veg: true, price: 450 },
  { name: "Absolut", category: "Vodka", section: "Bar", veg: true, price: 400 },
  { name: "Uluvka", category: "Vodka", section: "Bar", veg: true, price: 700 },

  // ─── BAR · Rum (30ml) ───
  { name: "Old Monk", category: "Rum", section: "Bar", veg: true, price: 200 },
  { name: "Bacardi Carta Blanca", category: "Rum", section: "Bar", veg: true, price: 300 },
  { name: "Bacardi Limon", category: "Rum", section: "Bar", veg: true, price: 300 },
  { name: "Segredo Aldia White", category: "Rum", section: "Bar", veg: true, price: 300 },
  { name: "Segredo Aldia Café", category: "Rum", section: "Bar", veg: true, price: 400 },
  { name: "Bacardi Gran Reserva 10 Yrs", category: "Rum", section: "Bar", veg: true, price: 900 },
  { name: "Bacardi Black", category: "Rum", section: "Bar", veg: true, price: 300 },

  // ─── BAR · Gin (30ml) ───
  { name: "Greater Than", category: "Gin", section: "Bar", veg: true, price: 300 },
  { name: "Beefeater", category: "Gin", section: "Bar", veg: true, price: 500 },
  { name: "Bombay Sapphire", category: "Gin", section: "Bar", veg: true, price: 500 },
  { name: "Hapusa", category: "Gin", section: "Bar", veg: true, price: 450 },
  { name: "Roku", category: "Gin", section: "Bar", veg: true, price: 900 },

  // ─── BAR · Tequila (30ml) ───
  { name: "Camino Silver", category: "Tequila", section: "Bar", veg: true, price: 450 },
  { name: "Camino Gold", category: "Tequila", section: "Bar", veg: true, price: 500 },
  { name: "Don Angel Silver", category: "Tequila", section: "Bar", veg: true, price: 550 },
  { name: "Desmondji 51%", category: "Tequila", section: "Bar", veg: true, price: 300 },
  { name: "Jose Cuervo Reposado", category: "Tequila", section: "Bar", veg: true, price: 500 },

  // ─── BAR · Brandy & Cognac (30ml) ───
  { name: "Mansion House", category: "Brandy & Cognac", section: "Bar", veg: true, price: 200 },
  { name: "Hennessy VS", category: "Brandy & Cognac", section: "Bar", veg: true, price: 800 },
  { name: "Morpheus XO", category: "Brandy & Cognac", section: "Bar", veg: true, price: 900 },
  { name: "Meukow VS", category: "Brandy & Cognac", section: "Bar", veg: true, price: 800 },

  // ─── BAR · Liqueur (30ml) ───
  { name: "Jagermeister", category: "Liqueur", section: "Bar", veg: true, price: 550 },
  { name: "Kahlua", category: "Liqueur", section: "Bar", veg: true, price: 350 },
  { name: "Baileys", category: "Liqueur", section: "Bar", veg: true, price: 400 },
  { name: "Campari", category: "Liqueur", section: "Bar", veg: true, price: 400 },
  { name: "Martini Bianco", category: "Liqueur", section: "Bar", veg: true, price: 400 },
  { name: "Martini Rosso", category: "Liqueur", section: "Bar", veg: true, price: 400 },

  // ─── BAR · Classic Cocktails ───
  { name: "Cosmopolitan", category: "Classic Cocktails", section: "Bar", veg: true, price: 500 },
  { name: "Classic Margarita", category: "Classic Cocktails", section: "Bar", veg: true, price: 500 },
  { name: "Daiquiri", category: "Classic Cocktails", section: "Bar", veg: true, price: 500 },
  { name: "Negroni", category: "Classic Cocktails", section: "Bar", veg: true, price: 600 },
  { name: "Mojito", category: "Classic Cocktails", section: "Bar", veg: true, price: 500 },
  { name: "Old Fashioned", category: "Classic Cocktails", section: "Bar", veg: true, price: 500 },
  { name: "Whiskey Sour", category: "Classic Cocktails", section: "Bar", veg: true, price: 500 },
  { name: "Long Island Ice Tea", category: "Classic Cocktails", section: "Bar", veg: true, price: 700 },
  { name: "Hot Toddy", category: "Classic Cocktails", section: "Bar", veg: true, price: 500 },
  { name: "Classic Martini", category: "Classic Cocktails", section: "Bar", veg: true, price: 500 },

  // ─── BAR · HOD Signature Cocktails ───
  { name: "Baileys Eclipse", category: "HOD Signature Cocktails", section: "Bar", veg: true, price: 600, signature: true },
  { name: "Smoke Wood", category: "HOD Signature Cocktails", section: "Bar", veg: true, price: 600, signature: true },
  { name: "Caribbean Beach", category: "HOD Signature Cocktails", section: "Bar", veg: true, price: 600, signature: true },
  { name: "Spiced & Twist", category: "HOD Signature Cocktails", section: "Bar", veg: true, price: 600, signature: true },
  { name: "Crimson Skies", category: "HOD Signature Cocktails", section: "Bar", veg: true, price: 600, signature: true },
  { name: "Asian Affaire", category: "HOD Signature Cocktails", section: "Bar", veg: true, price: 600, signature: true },

  // ─── BAR · Wine Cocktails ───
  { name: "Red Wine Sangria", category: "Wine Cocktails", section: "Bar", veg: true, price: 450 },
  { name: "Pineapple Pleaser", category: "Wine Cocktails", section: "Bar", veg: true, price: 450 },
  { name: "Sunset Sangria", category: "Wine Cocktails", section: "Bar", veg: true, price: 450 },
  { name: "Citrus Sunrise", category: "Wine Cocktails", section: "Bar", veg: true, price: 450 },
  { name: "Bellini", category: "Wine Cocktails", section: "Bar", veg: true, price: 650 },
  { name: "Mimosa", category: "Wine Cocktails", section: "Bar", veg: true, price: 550 },
  { name: "French 75", category: "Wine Cocktails", section: "Bar", veg: true, price: 550 },

  // ─── BAR · Beer Cocktails ───
  { name: "HOD Sandy", category: "Beer Cocktails", section: "Bar", veg: true, price: 400, signature: true },
  { name: "Michelada", category: "Beer Cocktails", section: "Bar", veg: true, price: 400 },
  { name: "Mango Mania", category: "Beer Cocktails", section: "Bar", veg: true, price: 400 },
  { name: "Basil Breeze", category: "Beer Cocktails", section: "Bar", veg: true, price: 400 },
  { name: "Beer Mojito", category: "Beer Cocktails", section: "Bar", veg: true, price: 400 },

  // ═════════════════════════════════════════════════════════════════
  // FOOD
  // ═════════════════════════════════════════════════════════════════

  // ─── Soup ───
  { name: "Manchow Chicken Soup", category: "Soup", section: "Food", veg: false, price: 199 },
  { name: "Chicken Hot and Sour Soup", category: "Soup", section: "Food", veg: false, price: 199 },
  { name: "Sweet Corn Chicken Soup", category: "Soup", section: "Food", veg: false, price: 199 },
  { name: "Veg Hot and Sour Soup", category: "Soup", section: "Food", veg: true, price: 149 },
  { name: "Sweet Corn Veg Soup", category: "Soup", section: "Food", veg: true, price: 149 },
  { name: "Manchow Veg Soup", category: "Soup", section: "Food", veg: true, price: 149 },

  // ─── Salad ───
  { name: "Chicken Caesar Salad", category: "Salad", section: "Food", veg: false, price: 249 },
  { name: "Veg Caesar Salad", category: "Salad", section: "Food", veg: true, price: 199 },
  { name: "Creamy Cucumber Salad", category: "Salad", section: "Food", veg: true, price: 199 },
  { name: "Green Salad", category: "Salad", section: "Food", veg: true, price: 149 },

  // ─── Starters · Non-Veg ───
  { name: "Mutton Seekh Kabab", category: "Starters Non-Veg", section: "Food", veg: false, price: 449 },
  { name: "Pepper Mutton", category: "Starters Non-Veg", section: "Food", veg: false, price: 399 },
  { name: "Chicken Kabab", category: "Starters Non-Veg", section: "Food", veg: false, price: 249 },
  { name: "Guntur Chicken Dry", category: "Starters Non-Veg", section: "Food", veg: false, price: 299, spicy: true },
  { name: "Pepper Chicken", category: "Starters Non-Veg", section: "Food", veg: false, price: 299 },
  { name: "Citrus Tandoor Prawns", category: "Starters Non-Veg", section: "Food", veg: false, price: 449 },
  { name: "Balsamic Pepper Chicken Tikka", category: "Starters Non-Veg", section: "Food", veg: false, price: 299 },
  { name: "Peri Peri Chicken Wings", category: "Starters Non-Veg", section: "Food", veg: false, price: 299, spicy: true },
  { name: "Basil Fish Tikka", category: "Starters Non-Veg", section: "Food", veg: false, price: 349 },
  { name: "Prawns Gamberi", category: "Starters Non-Veg", section: "Food", veg: false, price: 399 },
  { name: "Tandoor Pomfret Fish", category: "Starters Non-Veg", section: "Food", veg: false, price: 499 },
  { name: "Tandoor Peri Peri Eggs", category: "Starters Non-Veg", section: "Food", veg: false, price: 249, spicy: true },
  { name: "Crispy Chicken Wings", category: "Starters Non-Veg", section: "Food", veg: false, price: 299 },
  { name: "Chirga Tandoor Chicken (Full)", category: "Starters Non-Veg", section: "Food", veg: false, price: 699 },
  { name: "Chirga Tandoor Chicken (Half)", category: "Starters Non-Veg", section: "Food", veg: false, price: 399 },
  { name: "Chicken Seekh Kabab", category: "Starters Non-Veg", section: "Food", veg: false, price: 349 },
  { name: "Pop Corn Chicken", category: "Starters Non-Veg", section: "Food", veg: false, price: 249 },
  { name: "Classic Hot Wings", category: "Starters Non-Veg", section: "Food", veg: false, price: 299, spicy: true },
  { name: "Fish Fingers", category: "Starters Non-Veg", section: "Food", veg: false, price: 349 },
  { name: "Chilli Chicken Dry", category: "Starters Non-Veg", section: "Food", veg: false, price: 299, spicy: true },
  { name: "Chilli Prawns Dry", category: "Starters Non-Veg", section: "Food", veg: false, price: 449, spicy: true },
  { name: "Kung Pao Chicken", category: "Starters Non-Veg", section: "Food", veg: false, price: 299 },
  { name: "Chilli Oyster Chicken", category: "Starters Non-Veg", section: "Food", veg: false, price: 299, spicy: true },
  { name: "Rava Fry Fish", category: "Starters Non-Veg", section: "Food", veg: false, price: 399 },
  { name: "Tawa Fish", category: "Starters Non-Veg", section: "Food", veg: false, price: 399 },
  { name: "Koli Tangdi Kabab", category: "Starters Non-Veg", section: "Food", veg: false, price: 399 },
  { name: "Ghee Roast Prawns", category: "Starters Non-Veg", section: "Food", veg: false, price: 499 },
  { name: "Mutton Nalli Fry", category: "Starters Non-Veg", section: "Food", veg: false, price: 1099, spicy: true },
  { name: "Andhra Chilli Chicken", category: "Starters Non-Veg", section: "Food", veg: false, price: 349, spicy: true },
  { name: "Ghee Roast Chicken", category: "Starters Non-Veg", section: "Food", veg: false, price: 349 },

  // ─── Starters · Veg ───
  { name: "Peanut & Broccoli Coin Tikki", category: "Starters Veg", section: "Food", veg: true, price: 349 },
  { name: "Cauliflower Pops", category: "Starters Veg", section: "Food", veg: true, price: 249, spicy: true },
  { name: "Crispy Corn Salt & Pepper", category: "Starters Veg", section: "Food", veg: true, price: 249 },
  { name: "Slider Tikki", category: "Starters Veg", section: "Food", veg: true, price: 199 },
  { name: "Sweet Potato Ki Chaat", category: "Starters Veg", section: "Food", veg: true, price: 199 },
  { name: "Malai Paneer Tikka", category: "Starters Veg", section: "Food", veg: true, price: 349 },
  { name: "Paneer Tikka", category: "Starters Veg", section: "Food", veg: true, price: 349 },
  { name: "Celery Paneer Tikka", category: "Starters Veg", section: "Food", veg: true, price: 349 },
  { name: "Malai Mirch Broccoli & Mushroom", category: "Starters Veg", section: "Food", veg: true, price: 299 },
  { name: "Jalapeno Poppers", category: "Starters Veg", section: "Food", veg: true, price: 299 },
  { name: "Onion Ring", category: "Starters Veg", section: "Food", veg: true, price: 149 },
  { name: "Chilli Paneer", category: "Starters Veg", section: "Food", veg: true, price: 299, spicy: true },
  { name: "Chilli Mushroom", category: "Starters Veg", section: "Food", veg: true, price: 249, spicy: true },
  { name: "Salt & Pepper Baby Corn", category: "Starters Veg", section: "Food", veg: true, price: 249 },
  { name: "Chilli Baby Corn", category: "Starters Veg", section: "Food", veg: true, price: 249, spicy: true },

  // ─── Small Bites ───
  { name: "Naan Chips", category: "Small Bites", section: "Food", veg: true, price: 149 },
  { name: "Potato Tuk Chaat", category: "Small Bites", section: "Food", veg: true, price: 199 },
  { name: "French Fries", category: "Small Bites", section: "Food", veg: true, price: 199 },
  { name: "Cheese Garlic Fries", category: "Small Bites", section: "Food", veg: true, price: 249 },
  { name: "Loaded French Fries", category: "Small Bites", section: "Food", veg: true, price: 249 },
  { name: "Peri Peri French Fries", category: "Small Bites", section: "Food", veg: true, price: 249, spicy: true },
  { name: "HOD Bruschetta", category: "Small Bites", section: "Food", veg: true, price: 199, signature: true },
  { name: "HOD Peanut Masala", category: "Small Bites", section: "Food", veg: true, price: 199, signature: true },
  { name: "Potato Wedges", category: "Small Bites", section: "Food", veg: true, price: 249 },
  { name: "HOD Loaded Nachos", category: "Small Bites", section: "Food", veg: true, price: 249, signature: true },
  { name: "HOD Loaded Chicken Nachos", category: "Small Bites", section: "Food", veg: false, price: 299, signature: true },

  // ─── Bengaluru Special ───
  { name: "Stuffed Chilli Bajji", category: "Bengaluru Special", section: "Food", veg: true, price: 199 },
  { name: "Banana Bajji Fry", category: "Bengaluru Special", section: "Food", veg: true, price: 199 },
  { name: "Masala Vada", category: "Bengaluru Special", section: "Food", veg: true, price: 199 },
  { name: "Sabudana Vada", category: "Bengaluru Special", section: "Food", veg: true, price: 199 },
  { name: "Onion Pakoda", category: "Bengaluru Special", section: "Food", veg: true, price: 199 },
  { name: "Egg Pakoda", category: "Bengaluru Special", section: "Food", veg: false, price: 199 },

  // ─── Pizza ───
  { name: "Pickle Malai Mushroom Pizza", category: "Pizza", section: "Food", veg: true, price: 399 },
  { name: "City Market Pizza", category: "Pizza", section: "Food", veg: true, price: 399 },
  { name: "Cheese N Chilli Pizza", category: "Pizza", section: "Food", veg: true, price: 399 },
  { name: "Classic Margarita Pizza", category: "Pizza", section: "Food", veg: true, price: 399 },
  { name: "Cottage Cheese Corn Pizza", category: "Pizza", section: "Food", veg: true, price: 399 },
  { name: "Cheese N Chilli Toast", category: "Pizza", section: "Food", veg: true, price: 249 },
  { name: "Barbeque Chicken Pizza", category: "Pizza", section: "Food", veg: false, price: 449 },
  { name: "Mutton Keema Pizza", category: "Pizza", section: "Food", veg: false, price: 999 },
  { name: "Tandoor Singh Pizza", category: "Pizza", section: "Food", veg: false, price: 449 },
  { name: "Smoked Sausage Pizza", category: "Pizza", section: "Food", veg: false, price: 449 },
  { name: "Peri Peri Chicken Pizza", category: "Pizza", section: "Food", veg: false, price: 449, spicy: true },
  { name: "Chilli Prawns Pizza", category: "Pizza", section: "Food", veg: false, price: 499, spicy: true },

  // ─── Pasta (Veg ₹349 / Non-Veg ₹399) ───
  { name: "Penne Pasta", category: "Pasta", section: "Food", veg: true, price: 349, priceNote: "Veg ₹349 / Non-Veg ₹399" },
  { name: "Spaghetti Pasta", category: "Pasta", section: "Food", veg: true, price: 349, priceNote: "Veg ₹349 / Non-Veg ₹399" },
  { name: "Fusilli Pasta", category: "Pasta", section: "Food", veg: true, price: 349, priceNote: "Veg ₹349 / Non-Veg ₹399" },
  { name: "Mac 'N' Cheese", category: "Pasta", section: "Food", veg: true, price: 349, priceNote: "Veg ₹349 / Non-Veg ₹399" },

  // ─── Burger & Sandwich ───
  { name: "Garden Fresh Sandwich", category: "Burger & Sandwich", section: "Food", veg: true, price: 249 },
  { name: "Mushroom Cheese Burger", category: "Burger & Sandwich", section: "Food", veg: true, price: 249 },
  { name: "Wasabi & Cottage Cheese Green Peas Burger", category: "Burger & Sandwich", section: "Food", veg: true, price: 299 },
  { name: "Tandoor Chicken Burger", category: "Burger & Sandwich", section: "Food", veg: false, price: 299 },
  { name: "Lamb Sloppy Joe Burger", category: "Burger & Sandwich", section: "Food", veg: false, price: 399 },
  { name: "HOD Club Chicken Sandwich", category: "Burger & Sandwich", section: "Food", veg: false, price: 349, signature: true },

  // ─── Kolkata Special Roll ───
  { name: "Chicken Roll", category: "Kolkata Special Roll", section: "Food", veg: false, price: 249 },
  { name: "Double Egg Roll", category: "Kolkata Special Roll", section: "Food", veg: false, price: 199 },
  { name: "Veg Roll", category: "Kolkata Special Roll", section: "Food", veg: true, price: 149 },

  // ─── Continental ───
  { name: "Chicken Steak", category: "Continental", section: "Food", veg: false, price: 349 },
  { name: "Grilled Fish with Chimichurri Sauce", category: "Continental", section: "Food", veg: false, price: 349 },
  { name: "Lamb Chops", category: "Continental", section: "Food", veg: false, price: 549 },
  { name: "Fish & Chips", category: "Continental", section: "Food", veg: false, price: 449 },
  { name: "BBQ Chicken", category: "Continental", section: "Food", veg: false, price: 349 },
  { name: "Cottage Cheese Steak", category: "Continental", section: "Food", veg: true, price: 399 },

  // ─── Chef Special ───
  { name: "Spicy Crunchy Prawns", category: "Chef Special", section: "Food", veg: false, price: 1199, spicy: true, signature: true },
  { name: "Duplex Mushroom", category: "Chef Special", section: "Food", veg: true, price: 299, signature: true },
  { name: "Hummus Platter", category: "Chef Special", section: "Food", veg: true, price: 399 },
  { name: "Koliwada Fish", category: "Chef Special", section: "Food", veg: false, price: 399, signature: true },
  { name: "Vietnamese Summer Roll", category: "Chef Special", section: "Food", veg: true, price: 349 },

  // ─── Egg Special ───
  { name: "Chilli Eggs", category: "Egg Special", section: "Food", veg: false, price: 199, spicy: true },
  { name: "Boiled Eggs", category: "Egg Special", section: "Food", veg: false, price: 119 },
  { name: "Fried Eggs", category: "Egg Special", section: "Food", veg: false, price: 119 },
  { name: "Egg Bhurji", category: "Egg Special", section: "Food", veg: false, price: 179 },
  { name: "Scrambled Eggs", category: "Egg Special", section: "Food", veg: false, price: 119 },
  { name: "Classic Omelette", category: "Egg Special", section: "Food", veg: false, price: 199 },
  { name: "Cheese Omelette", category: "Egg Special", section: "Food", veg: false, price: 199 },
  { name: "Boiled Peri Peri Eggs", category: "Egg Special", section: "Food", veg: false, price: 119, spicy: true },
  { name: "Masala Cheese Omelette", category: "Egg Special", section: "Food", veg: false, price: 199 },

  // ─── Indian · Biryani ───
  { name: "Veg Dum Biryani", category: "Biryani", section: "Food", veg: true, price: 299 },
  { name: "Mutton Dum Biryani", category: "Biryani", section: "Food", veg: false, price: 449 },
  { name: "Chicken Dum Biryani", category: "Biryani", section: "Food", veg: false, price: 349 },
  { name: "Chicken Dhonne Biryani", category: "Biryani", section: "Food", veg: false, price: 349 },

  // ─── Indian Breads ───
  { name: "Tandoori Roti / Butter Roti", category: "Indian Breads", section: "Food", veg: true, price: 49, priceNote: "Plain ₹49 / Butter ₹69" },
  { name: "Plain Naan / Butter Naan", category: "Indian Breads", section: "Food", veg: true, price: 49, priceNote: "Plain ₹49 / Butter ₹69" },
  { name: "Garlic Naan / Cheese Chilli Naan", category: "Indian Breads", section: "Food", veg: true, price: 49, priceNote: "Garlic ₹49 / Cheese Chilli ₹69" },
  { name: "Aloo Paratha", category: "Indian Breads", section: "Food", veg: true, price: 69 },
  { name: "Plain / Butter / Paneer Kulcha", category: "Indian Breads", section: "Food", veg: true, price: 59, priceNote: "Plain ₹59 / Butter ₹69 / Paneer ₹79" },
  { name: "Assorted Indian Bread Basket", category: "Indian Breads", section: "Food", veg: true, price: 249 },

  // ─── Gravy ───
  { name: "Butter Chicken", category: "Gravy", section: "Food", veg: false, price: 349 },
  { name: "Chicken Tikka Masala", category: "Gravy", section: "Food", veg: false, price: 349, spicy: true },
  { name: "Kadai Chicken", category: "Gravy", section: "Food", veg: false, price: 349, spicy: true },
  { name: "Mutton Rogan Josh", category: "Gravy", section: "Food", veg: false, price: 449 },
  { name: "Dal Tadka", category: "Gravy", section: "Food", veg: true, price: 199 },
  { name: "Dal Palak", category: "Gravy", section: "Food", veg: true, price: 249 },
  { name: "Dal Makhani", category: "Gravy", section: "Food", veg: true, price: 249 },
  { name: "Kadai Paneer", category: "Gravy", section: "Food", veg: true, price: 349, spicy: true },
  { name: "Palak Paneer", category: "Gravy", section: "Food", veg: true, price: 349 },
  { name: "Paneer Tikka Masala", category: "Gravy", section: "Food", veg: true, price: 349, spicy: true },
  { name: "Kadai Veg", category: "Gravy", section: "Food", veg: true, price: 249, spicy: true },
  { name: "Mixed Veg Jalfrezi", category: "Gravy", section: "Food", veg: true, price: 249, spicy: true },
  { name: "Schezwan Chicken Gravy", category: "Gravy", section: "Food", veg: false, price: 299, spicy: true },
  { name: "Chilli Chicken Gravy", category: "Gravy", section: "Food", veg: false, price: 299, spicy: true },
  { name: "Hunan Chicken Gravy", category: "Gravy", section: "Food", veg: false, price: 299, spicy: true },
  { name: "Chicken Hot Garlic Gravy", category: "Gravy", section: "Food", veg: false, price: 299, spicy: true },
  { name: "Prawns Hot Garlic Gravy", category: "Gravy", section: "Food", veg: false, price: 399, spicy: true },

  // ─── Fried Rice ───
  { name: "Chicken Fried Rice", category: "Fried Rice", section: "Food", veg: false, price: 299 },
  { name: "Schezwan Chicken Fried Rice", category: "Fried Rice", section: "Food", veg: false, price: 299, spicy: true },
  { name: "Veg Fried Rice", category: "Fried Rice", section: "Food", veg: true, price: 249 },
  { name: "Veg Chilli Garlic Fried Rice", category: "Fried Rice", section: "Food", veg: true, price: 249, spicy: true },

  // ─── Noodles ───
  { name: "Chicken Hakka Noodles", category: "Noodles", section: "Food", veg: false, price: 299 },
  { name: "Schezwan Chicken Noodles", category: "Noodles", section: "Food", veg: false, price: 299, spicy: true },
  { name: "Veg Hakka Noodles", category: "Noodles", section: "Food", veg: true, price: 249 },
  { name: "Veg Chilli Garlic Noodles", category: "Noodles", section: "Food", veg: true, price: 249, spicy: true },

  // ─── Rice ───
  { name: "Steam Rice", category: "Rice", section: "Food", veg: true, price: 149 },
  { name: "Jeera Rice", category: "Rice", section: "Food", veg: true, price: 199 },
  { name: "Ghee Rice", category: "Rice", section: "Food", veg: true, price: 199 },
  { name: "Lemon Rice", category: "Rice", section: "Food", veg: true, price: 199 },
  { name: "Curd Rice", category: "Rice", section: "Food", veg: true, price: 199 },
  { name: "Dal Khichdi", category: "Rice", section: "Food", veg: true, price: 199 },
  { name: "Peas Pulao", category: "Rice", section: "Food", veg: true, price: 199 },
  { name: "Vegetable Pulao", category: "Rice", section: "Food", veg: true, price: 249 },

  // ─── Meals Bowl ───
  { name: "Chettinad Veg Bowl", category: "Meals Bowl", section: "Food", veg: true, price: 299, spicy: true },
  { name: "Chettinad Chicken Bowl", category: "Meals Bowl", section: "Food", veg: false, price: 349, spicy: true },
  { name: "Chettinad Prawns Bowl", category: "Meals Bowl", section: "Food", veg: false, price: 449, spicy: true },
  { name: "Chicken Makhani Bowl", category: "Meals Bowl", section: "Food", veg: false, price: 399 },
  { name: "Paneer Makhani Bowl", category: "Meals Bowl", section: "Food", veg: true, price: 349 },
  { name: "Hangover in Bangkok Prawns", category: "Meals Bowl", section: "Food", veg: false, price: 449, signature: true },
  { name: "Hangover in Bangkok Chicken", category: "Meals Bowl", section: "Food", veg: false, price: 399, signature: true },
  { name: "Hangover in Bangkok Veg", category: "Meals Bowl", section: "Food", veg: true, price: 319, signature: true },

  // ─── Pan Asian · Momos ───
  { name: "Chicken Momo", category: "Momos", section: "Food", veg: false, price: 199 },
  { name: "Ragi Chicken Momo", category: "Momos", section: "Food", veg: false, price: 199 },
  { name: "Vegetable Momo", category: "Momos", section: "Food", veg: true, price: 149 },
  { name: "Ragi Veg Momo", category: "Momos", section: "Food", veg: true, price: 149 },
  { name: "Mushroom Momo", category: "Momos", section: "Food", veg: true, price: 199 },
  { name: "Paneer Momo", category: "Momos", section: "Food", veg: true, price: 199 },

  // ─── Pan Asian · Thai ───
  { name: "Veg Thai Green Curry with Rice", category: "Thai", section: "Food", veg: true, price: 349 },
  { name: "Chicken Thai Green Curry with Rice", category: "Thai", section: "Food", veg: false, price: 399 },
  { name: "Prawns Thai Green Curry with Rice", category: "Thai", section: "Food", veg: false, price: 501 },

  // ─── Sizzler Hot Platter ───
  { name: "HOD Vegetarian Platter", category: "Sizzler Hot Platter", section: "Food", veg: true, price: 1299, signature: true },
  { name: "HOD Non-Veg Platter", category: "Sizzler Hot Platter", section: "Food", veg: false, price: 1799, signature: true },
  { name: "Sixteen Till I Die (Wings Platter)", category: "Sizzler Hot Platter", section: "Food", veg: false, price: 1399, signature: true },

  // ─── Desserts ───
  { name: "Hot Chocolate Fudge", category: "Desserts", section: "Food", veg: true, price: 249 },
  { name: "Fresh Cut Fruit Ice Cream", category: "Desserts", section: "Food", veg: true, price: 249 },
  { name: "Gajar Halwa", category: "Desserts", section: "Food", veg: true, price: 249 },
  { name: "Gulab Jamun", category: "Desserts", section: "Food", veg: true, price: 199 },
  { name: "Mysore Pak with Ice Cream", category: "Desserts", section: "Food", veg: true, price: 249 },
];

// ═══════════════════════════════════════════════════════════════════
// SEED
// ═══════════════════════════════════════════════════════════════════
async function seedMenu() {
  const colRef = db.collection("posBotMenu");

  // 1. Delete every existing doc (safe re-run)
  console.log("Wiping existing posBotMenu...");
  const existing = await colRef.limit(500).get();
  const batchDel = db.batch();
  existing.docs.forEach((d) => batchDel.delete(d.ref));
  if (existing.size > 0) await batchDel.commit();
  console.log(`  Deleted ${existing.size} old docs.`);

  // 2. Insert fresh (chunked at 400 per batch, Firestore limit is 500)
  console.log(`Seeding ${menuItems.length} menu items...`);
  for (let i = 0; i < menuItems.length; i += 400) {
    const batch = db.batch();
    const chunk = menuItems.slice(i, i + 400);
    chunk.forEach((item) => {
      const ref = colRef.doc();
      batch.set(ref, {
        ...item,
        keywords: [
          item.name.toLowerCase(),
          item.category.toLowerCase(),
          item.section.toLowerCase(),
          item.veg ? "veg" : "non-veg",
          ...(item.spicy ? ["spicy"] : []),
          ...(item.signature ? ["signature", "hod special"] : []),
        ].join(" "),
        currency: "INR",
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    });
    await batch.commit();
    console.log(`  Wrote ${Math.min(i + 400, menuItems.length)} / ${menuItems.length}`);
  }

  // 3. Verification
  const finalCount = (await colRef.count().get()).data().count;
  console.log(`\n✅ DONE. posBotMenu now has ${finalCount} items.`);
  console.log(`   Bar items: ${menuItems.filter((m) => m.section === "Bar").length}`);
  console.log(`   Food items: ${menuItems.filter((m) => m.section === "Food").length}`);
  console.log(`   Veg: ${menuItems.filter((m) => m.veg).length} · Non-Veg: ${menuItems.filter((m) => !m.veg).length}`);
  console.log(`   Signatures: ${menuItems.filter((m) => m.signature).length}`);
}

seedMenu()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("❌ Seed failed:", err);
      process.exit(1);
    });

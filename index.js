const express = require('express')
const cors = require('cors');
const app = express()
require('dotenv').config();
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const stripe = require('stripe')(process.env.STRIPE_SECRET);
const port = process.env.PORT || 3000;


const admin = require("firebase-admin");
const serviceAccount = require("./zap-shift-firebase-adminsdk.json");
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});


function generateTrackingId() {
    const prefix = "ZAP";
    const random = Math.random().toString(36).substring(2, 10).toUpperCase();
    return `${prefix}-${random}`;
}



// middle-ware
app.use(cors());
app.use(express.json());

// customs middle-ware
const verifyFBToken = async (req, res, next) => {
    // console.log('headers in the middle-ware', req.headers.authorization);
    const token = req.headers.authorization;
    if(!token){
        return res.status(401).send({ message: 'Unauthorized access!' });
    }
    try{
        const idToken = token.split(' ')[1];
        const decoded = await admin.auth().verifyIdToken(idToken);
        console.log('decoded in the token', decoded);
        req.decoded_email = decoded.email;
        next();
    }
    catch(err){
        return res.status(401).send({ message: 'Unauthorized access!' });
    }
};



const uri = `mongodb+srv://${process.env.BD_USER}:${process.env.DB_PASS}@cluster0.w0v9pwr.mongodb.net/?appName=Cluster0`;

// MongoClient
const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  }
});

async function run() {
    try{
        await client.connect();

        const db = client.db('zap_shift_db');
        const usersCollection = db.collection('users');
        const parcelsCollection = db.collection('parcels');
        const paymentCollection = db.collection('payments');
        const ridersCollection = db.collection('riders');

        // parcels api
        app.get('/parcels', async (req, res) => {
            const query = {}
            const {email} = req.query;
            if(email){
                query.senderEmail = email;
            }
            const options = {sort : {createdAt : -1}}
            const cursor = parcelsCollection.find(query, options);
            const result = await cursor.toArray();
            res.send(result);
        });

        app.post('/parcels', async (req, res) => {
            const parcel = req.body;
            // parcel created time
            parcel.createdAt = new Date();
            const result = await parcelsCollection.insertOne(parcel);
            res.send(result);
        });

        // parcel delete
        app.delete('/parcels/:id', async (req, res) => {
            const id = req.params.id;
            const query = {_id : new ObjectId(id)};
            const result = await parcelsCollection.deleteOne(query);
            res.send(result)
        });

        // parcel payment
        app.get('/parcels/:id', async (req, res) => {
            const id = req.params.id;
            const query = {_id : new ObjectId(id)};
            const result = await parcelsCollection.findOne(query);
            res.send(result);
        });




        // payment related api
        app.post('/create-checkout-session', async (req, res) => {
            const paymentInfo = req.body;
            const amount = parseInt(paymentInfo.cost) * 100;
            const session = await stripe.checkout.sessions.create({
                line_items: [
                    {
                        price_data: {
                            currency: 'USD',
                            unit_amount: amount,
                            product_data: {
                                name: paymentInfo.parcelName
                            }
                        },
                        quantity: 1,
                    },
                ],
                customer_email: paymentInfo.senderEmail,
                mode: 'payment',
                payment_intent_data: {
                    metadata: {
                        parcelId: paymentInfo.parcelId,
                        parcelName: paymentInfo.parcelName
                    }
                },
                metadata: {
                    parcelId: paymentInfo.parcelId,
                    parcelName: paymentInfo.parcelName
                },
                success_url: `${process.env.SITE_DOMAIN}/dashboard/payment-success?session_id={CHECKOUT_SESSION_ID}`,
                cancel_url: `${process.env.SITE_DOMAIN}/dashboard/payment-cancel`
            });
            console.log(session);
            res.send({ url: session.url });
        });


      // payment check
      app.patch('/payment-success', async (req, res) => {
        try {
            const sessionId = req.query.session_id;
            if (!sessionId) return res.status(400).send({ success: false, message: "Missing session_id" });
            const session = await stripe.checkout.sessions.retrieve(sessionId);
            if (session.payment_status !== 'paid') {
                return res.send({ success: false, message: "Payment not completed" });
            }
            const parcelId = session.metadata.parcelId;
            const query = { _id: new ObjectId(parcelId) };
            const transactionId = session.payment_intent;
            // Generate tracking ID if needed
            const trackingId = generateTrackingId();
            // Update parcel with payment status and tracking ID
            const updatedParcel = await parcelsCollection.findOneAndUpdate(
                query,
                { $set: { paymentStatus: 'paid', trackingId: trackingId } },
                { returnDocument: 'after' }
            );
            // Insert payment (idempotent)
            const paymentData = {
                amount: session.amount_total / 100,
                currency: session.currency,
                customerEmail: session.customer_email,
                parcelId: parcelId,
                parcelName: session.metadata.parcelName,
                transactionId: transactionId,
                payment_status: session.payment_status,
                trackingId: trackingId,
                paidAt: new Date()
            };
            await paymentCollection.updateOne(
                { transactionId: transactionId },
                { $setOnInsert: paymentData },
                { upsert: true }
            );
            const insertedPayment = await paymentCollection.findOne({ transactionId: transactionId });
            return res.send({
                success: true,
                modifyParcel: updatedParcel.value,
                paymentInfo: insertedPayment
            });

        } catch (error) {
            console.error("Payment success error:", error);
            res.status(500).send({ success: false, message: "Server error" });
        }
    });

    // payment related api
    app.get('/payments', verifyFBToken, async (req, res) => {
        const email = req.query.email;
        const query = {};
        // console.log(req.headers);
        if(email) {
          query.customerEmail = email;
          if(email !== req.decoded_email){
            return res.status(403).send({ message: 'Forbidden access!' });
          }
        }
        const cursor = paymentCollection.find(query);
        const result = await cursor.toArray();
        res.send(result)
    });

    // user rlated api
    app.post('/users', async (req, res) =>{
        const user = req.body;
        user.role = 'user';
        user.createdAt = new Date();

        const email = user.email;
        const userExists = await usersCollection.findOne({email});
        if(userExists){
            return res.send({ message: 'User exists!' })
        }

        const result = await usersCollection.insertOne(user);
        res.send(result)
    });

    app.get('/users', async (req, res) => {
        const cursor = usersCollection.find();
        const result = await cursor.toArray();
        res.send(result);
    });

    app.patch('/users/:id', async (req, res) => {
        const id = req.params.id;
        const roleInfo = req.body;
        const query = { _id: new ObjectId(id) };
        const updatedDoc = {
            $set: {
                role: roleInfo.role
            }
        };
        const result = await usersCollection.updateOne(query, updatedDoc);
        res.send(result);
    });


    // riders related api
    app.post('/riders', async (req, res) =>{
        const rider = req.body;
        rider.status = 'panding';
        rider.createdAt = new Date();

        const result = await ridersCollection.insertOne(rider);
        res.send(result);
    });

    app.get('/riders', async (req, res) => {
        const query = {};
        if (req.query.status) {
            query.status = req.query.status;
        }
        const cursor = ridersCollection.find(query);
        const result = await cursor.toArray();
        res.send(result);
    });

    app.patch('/riders/:id', verifyFBToken, async (req, res) => {
        const status = req.body.status;
        const id = req.params.id;
        // Update rider status
        const query = { _id: new ObjectId(id) };
        const updatedDoc = { $set: { status: status } };
        const result = await ridersCollection.updateOne(query, updatedDoc);
        // If approved, update user's role to 'rider'
        if (status === 'approved') {
            const email = req.body.email;
            const userQuery = { email: email };
            const updateUser = { $set: { role: 'rider' } };
            await usersCollection.updateOne(userQuery, updateUser);
        }
        res.send(result);
    });









        
        await client.db("admin").command({ ping: 1 });
        console.log("Pinged your deployment. You successfully connected to MongoDB!");
    }
    finally{

    }
}


run().catch(console.dir);







app.get('/', (req, res) => {
  res.send('Zapshift runnig!')
})

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`)
})

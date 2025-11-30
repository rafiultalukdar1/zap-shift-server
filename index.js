const express = require('express')
const cors = require('cors');
const app = express()
require('dotenv').config();
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');
const stripe = require('stripe')(process.env.STRIPE_SECRET);
const port = process.env.PORT || 3000;


// middle-ware
app.use(cors());
app.use(express.json());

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
        const parcelsCollection = db.collection('parcels');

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
                metadata: {
                  parcelId: paymentInfo.parcelId,
                  parcelName: paymentInfo.parcelName
                },
                success_url: `${process.env.SITE_DOMAIN}/dashboard/payment-success?session_id={CHECKOUT_SESSION_ID}`,
                cancel_url: `${process.env.SITE_DOMAIN}/dashboard/payment-cancel`,
            });
            console.log(session);
            res.send({url: session.url})
        });


        // payment check
        app.patch('/payment-success', async (req, res) => {
            const sessionId = req.query.session_id;
            const session = await stripe.checkout.sessions.retrieve(sessionId);
            if(session.payment_status === 'paid'){
              const id = session.metadata.parcelId;
              const query = {_id : new ObjectId(id)};
              const update = {
                $set: {
                  paymentStatus: 'paid'
                }
              }
              const result = await parcelsCollection.updateOne(query, update);

              const payment = {
                amount: session.amount_total/100,
                currency: session.currency,
                customerEmail: session.customer_email,
                parcelId: session.metadata.parcelId,
                parcelName: session.metadata.parcelName,
                transectionId: session. payment_intent
              }

              res.send(result);
            }
            res.send({success: false})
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
